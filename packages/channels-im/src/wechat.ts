import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { channelAdapterKey, conversationStoreKey, definePlugin } from "@pasa/types";
import { config, field, fields, ownerChat, textParts } from "./common.js";
import { wechatApi, WechatApiError, wechatBaseUrl, wechatId } from "./wechat-api.js";

const key = channelAdapterKey("wechat");
type LoadBinding = (accountId: string, ownerId: string) => { token: string; baseUrl: string };

function incoming(input: unknown, account: string, owner: string) {
  const m = fields(input);
  if (m.message_type !== 1 || m.from_user_id !== owner || m.group_id || m.delete_time_ms
      || (m.to_user_id && m.to_user_id !== account) || (m.message_state != null && m.message_state !== 2)
      || !Array.isArray(m.item_list)) return;
  // The transport preserves numeric IDs outside JS's safe integer range as decimal strings.
  const value = m.message_id;
  const id = typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value)
    : typeof value === "string" && wechatId.test(value) && value !== "0" ? value
    : typeof m.client_id === "string" && wechatId.test(m.client_id) ? "client:" + m.client_id : undefined;
  if (!id) return;
  const text = m.item_list.flatMap(item => {
    const { type, text_item, is_completed } = fields(item);
    const { text } = fields(text_item);
    return type === 1 && is_completed !== false && typeof text === "string" && text.trim() ? [text] : [];
  }).join("\n");
  if (!text) return;
  return { id, text, context: typeof m.context_token === "string" ? m.context_token : "" };
}

class BindingExpired extends Error {
  constructor() { super("微信绑定已失效，请重新扫码连接。"); }
}

// The host owns credentials. Only public binding IDs belong in the plugin profile.
export function createWechatPlugin(load: LoadBinding = () => { throw new BindingExpired(); }) {
  return definePlugin({
    manifest: {
      id: "channel-wechat", version: "0.1.0", apiVersion: "^1.0.0",
      requires: { services: { [conversationStoreKey]: "^1.0.0" } },
      provides: { [key]: "1.0.0" },
    },
    schema: {
      parse(input: unknown) {
        const cfg = config(input, ["accountId", "ownerId"]);
        return { accountId: field(cfg, "accountId", wechatId), ownerId: field(cfg, "ownerId", wechatId) };
      },
    },
    setup(ctx, { accountId, ownerId }) {
      const chat = ownerChat({ channelId: "wechat", accountId }, ownerId, ownerId);
      const store = ctx.get(conversationStoreKey);
      const scope = "wechat:" + JSON.stringify([accountId, ownerId]) + ":";
      const lifetime = new AbortController();
      ctx.onDispose(() => lifetime.abort());
      let binding: ReturnType<LoadBinding> | undefined;

      async function request(method: "getupdates" | "sendmessage", body: object, signal: AbortSignal, timeoutMs = 15_000) {
        if (!binding) {
          try {
            const { token, baseUrl } = load(accountId, ownerId);
            if (!token?.trim()) throw new BindingExpired();
            binding = { token, baseUrl: wechatBaseUrl(baseUrl) };
          } catch { throw new BindingExpired(); }
        }
        const result = await wechatApi(binding.baseUrl, "/ilink/bot/" + method, {
          token: binding.token, body, signal, timeoutMs,
        });
        if (result.ret === -14 || result.errcode === -14) throw new BindingExpired();
        if ((result.ret != null && result.ret !== 0) || (result.errcode != null && result.errcode !== 0)) {
          throw new Error("微信暂时未能处理本次请求。");
        }
        return result;
      }

      ctx.provide(key, {
        instance: chat.instance,
        capabilities: { privateOwner: true, acknowledgements: false, replyTo: true, suggestedReplies: "text" },
        async *receive(cancel, onReady, onAccepted) {
          const signal = AbortSignal.any([cancel, lifetime.signal]);
          let cursor = store.get(scope + "cursor") ?? "";
          let timeout = 35_000, failures = 0;
          let ready = false;
          while (!signal.aborted) {
            let page;
            try {
              page = await request("getupdates", { get_updates_buf: cursor }, signal, timeout);
              if (page.msgs != null && !Array.isArray(page.msgs)) throw new Error("微信消息格式异常。");
              failures = 0;
            } catch (error) {
              if (signal.aborted) return;
              if (error instanceof BindingExpired) throw error;
              if (error instanceof WechatApiError) {
                if ([401, 403].includes(error.status)) throw new BindingExpired();
                if (error.status === 408) continue;
              }
              if (++failures > 3) throw new Error("微信消息接收失败，请检查连接。");
              await delay(1000 * 2 ** (failures - 1), undefined, { signal }).catch(() => {});
              continue;
            }
            if (signal.aborted) return;
            if (!ready) { ready = true; onReady?.(); }
            const suggested = page.longpolling_timeout_ms;
            if (typeof suggested === "number" && Number.isSafeInteger(suggested) && suggested > 0) {
              timeout = Math.min(120_000, suggested + 5_000);
            }
            const batch = new Map<string, ReturnType<typeof chat.message>>();
            for (const raw of page.msgs ?? []) {
              const item = incoming(raw, accountId, ownerId);
              if (!item || batch.has(item.id) || store.get(scope + "seen:" + item.id)) continue;
              const message = chat.message(item.id, item.text);
              // The context belongs to this request, even if another message arrives before a Worker finishes.
              if (item.context) {
                store.set(scope + "reply:" + item.id, item.context);
                store.set(scope + "latest", item.context);
              }
              batch.set(item.id, message);
              onAccepted?.(message);
            }
            for (const message of batch.values()) {
              if (signal.aborted) return;
              yield message;
              if (signal.aborted) return;
              store.set(scope + "seen:" + message.id, "1");
            }
            // If interrupted mid-page, the host also deduplicates on durable incoming message IDs.
            if (typeof page.get_updates_buf === "string" && page.get_updates_buf && page.get_updates_buf !== cursor) {
              cursor = page.get_updates_buf;
              store.set(scope + "cursor", cursor);
            }
          }
        },
        async send(address, message) {
          chat.check(address);
          const context = message.replyTo ? store.get(scope + "reply:" + message.replyTo) : store.get(scope + "latest");
          for (const text of textParts(message)) {
            await request("sendmessage", { msg: {
              from_user_id: "", to_user_id: ownerId, client_id: randomUUID(),
              message_type: 2, message_state: 2, ...(context && { context_token: context }),
              item_list: [{ type: 1, text_item: { text } }],
            } }, lifetime.signal);
          }
        },
      });
    },
  });
}
