import { setTimeout as delay } from "node:timers/promises";
import { channelAdapterKey, definePlugin } from "@pasa/types";
import { config, field, fields, ownerChat, post, secret, textParts } from "./common.js";

const service = channelAdapterKey("telegram");

function numericId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export const telegramPlugin = definePlugin({
  manifest: {
    id: "channel-telegram", version: "0.1.0", apiVersion: "^1.0.0", provides: { [service]: "1.0.0" },
  },
  schema: {
    parse(input: unknown) {
      const values = config(input, ["accountId", "ownerId", "tokenEnv"]);
      const id = /^[1-9]\d*$/;
      const accountId = field(values, "accountId", id);
      const ownerId = field(values, "ownerId", id);
      if (!numericId(Number(accountId)) || !numericId(Number(ownerId))) throw new TypeError("Invalid Telegram ID");
      return { values, accountId, ownerId };
    },
  },
  setup(context, { values, accountId, ownerId }) {
    const token = secret(values, "tokenEnv", "TELEGRAM_BOT_TOKEN");
    const chat = ownerChat({ channelId: "telegram", accountId }, ownerId, ownerId);
    const lifetime = new AbortController();
    context.onDispose(() => lifetime.abort());

    async function request(method: string, params: Record<string, unknown>, signal = lifetime.signal) {
      const timeout = AbortSignal.timeout(method === "getUpdates" ? 35_000 : 12_000);
      const data = await post(`https://api.telegram.org/bot${token}/${method}`, params, AbortSignal.any([signal, timeout]));
      if (data.ok !== true) throw new Error(`Telegram ${method} failed`);
      return data.result;
    }

    let checked: Promise<void> | undefined;
    function checkBot() {
      checked ??= request("getMe", {}).then((result) => {
        const bot = fields(result);
        if (!numericId(bot.id) || String(bot.id) !== accountId || bot.is_bot !== true) {
          throw new Error("Telegram token does not match accountId");
        }
      }).catch((error: unknown) => {
        checked = undefined;
        throw error;
      });
      return checked;
    }

    context.provide(service, {
      instance: chat.instance,
      capabilities: { privateOwner: true, acknowledgements: false, replyTo: true, suggestedReplies: "text" },
      async *receive(cancel, onReady, onAccepted) {
        const signal = AbortSignal.any([cancel, lifetime.signal]);
        if (signal.aborted) return;
        await checkBot();
        onReady?.();
        let offset = 0;
        let failures = 0;
        while (!signal.aborted) {
          let updates;
          try {
            updates = await request("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, signal);
            if (!Array.isArray(updates)) throw new Error("Invalid Telegram updates");
            failures = 0;
          } catch (error) {
            if (signal.aborted) return;
            if (++failures > 3) throw error;
            await delay(1000 * 2 ** (failures - 1), undefined, { signal }).catch(() => {});
            continue;
          }
          const batch = [];
          for (const update of updates) {
            if (signal.aborted) return;
            const { update_id, message } = fields(update);
            if (!numericId(update_id) || update_id < offset) continue;
            offset = update_id + 1;
            const { from, chat: room, message_id, text } = fields(message);
            const sender = fields(from);
            const target = fields(room);
            if (sender.is_bot !== false || sender.id !== Number(ownerId) ||
                target.type !== "private" || target.id !== Number(ownerId) ||
                !numericId(message_id) || typeof text !== "string" || !text.trim()) continue;
            const admitted = chat.message(String(message_id), text);
            batch.push(admitted);
            onAccepted?.(admitted);
          }
          for (const message of batch) {
            if (signal.aborted) return;
            yield message;
          }
        }
      },
      async send(address, message) {
        chat.check(address);
        await checkBot();
        const reply = Number(message.replyTo);
        for (const text of textParts(message)) {
          await request("sendMessage", {
            chat_id: Number(ownerId), text,
            link_preview_options: { is_disabled: true },
            ...(numericId(reply) && { reply_parameters: { message_id: reply, allow_sending_without_reply: true } }),
          });
        }
      },
    });
  },
});
