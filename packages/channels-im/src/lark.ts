import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { channelAdapterKey, definePlugin, type ChannelMessage } from "@pasa/types";
import { config, field, fields, ownerChat, post, secret, textParts } from "./common.js";

type Platform = "feishu" | "lark";

function settings(channelId: Platform, input: unknown) {
  const values = config(input, [
    "accountId", "ownerId", "tenantId", "conversationId", "port", "appSecretEnv", "encryptKeyEnv", "verificationTokenEnv",
  ]);
  const port = values.port === undefined ? (channelId === "feishu" ? 8787 : 8788) : values.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError("Invalid IM port");
  return {
    values, port,
    accountId: field(values, "accountId"),
    tenantId: field(values, "tenantId"),
    ownerId: field(values, "ownerId", /^ou_\S+$/),
    conversationId: field(values, "conversationId", /^oc_\S+$/),
  };
}

// URL verification has no signature. Only an encrypted challenge with the correct
// verification token may use that path. All message events require both checks.
async function readEvent(request: IncomingMessage, encryptKey: string, token: string) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error("Event too large");
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const timestamp = request.headers["x-lark-request-timestamp"];
  const nonce = request.headers["x-lark-request-nonce"];
  const signature = request.headers["x-lark-signature"];
  if (signature !== undefined) {
    if (typeof timestamp !== "string" || !/^\d+$/.test(timestamp) ||
        Math.abs(Date.now() - Number(timestamp) * (timestamp.length === 13 ? 1 : 1000)) > 300_000 ||
        typeof nonce !== "string" || !nonce ||
        typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return;
    const expected = createHash("sha256").update(timestamp + nonce + encryptKey).update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return;
  }
  const encrypted = Buffer.from(field(fields(JSON.parse(body.toString())), "encrypt"), "base64");
  const key = createHash("sha256").update(encryptKey).digest();
  const decipher = createDecipheriv("aes-256-cbc", key, encrypted.subarray(0, 16));
  const bytes = Buffer.concat([decipher.update(encrypted.subarray(16)), decipher.final()]);
  const data = fields(JSON.parse(bytes.toString()));
  if (data.type === "url_verification" && data.token === token && typeof data.challenge === "string") {
    return { challenge: data.challenge };
  }
  const header = fields(data.header);
  if (!signature || data.schema !== "2.0" || header.token !== token) return;
  return { header, event: fields(data.event) };
}

function larkChannel(channelId: Platform) {
  const service = channelAdapterKey(channelId);
  const host = channelId === "feishu" ? "open.feishu.cn" : "open.larksuite.com";
  const prefix = channelId.toUpperCase();
  return definePlugin({
    manifest: {
      id: `channel-${channelId}`, version: "0.1.0", apiVersion: "^1.0.0", provides: { [service]: "1.0.0" },
    },
    schema: { parse: (input: unknown) => settings(channelId, input) },
    setup(context, { values, port, accountId, tenantId, ownerId, conversationId }) {
      const appSecret = secret(values, "appSecretEnv", `${prefix}_APP_SECRET`);
      const encryptKey = secret(values, "encryptKeyEnv", `${prefix}_ENCRYPT_KEY`);
      const verification = secret(values, "verificationTokenEnv", `${prefix}_VERIFICATION_TOKEN`);
      const chat = ownerChat({ channelId, accountId, tenantId }, ownerId, conversationId);
      const lifetime = new AbortController();
      const accepted = new Set<string>();
      context.onDispose(() => lifetime.abort());

      async function api(path: string, body: Record<string, unknown>, token?: string) {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]);
        const data = await post(`https://${host}/open-apis/${path}`, body, signal, token);
        if (data.code !== 0) throw new Error(`${channelId} API request failed`);
        return data;
      }
      let cached: { token: string; expires: number } | undefined;
      async function accessToken() {
        if (!cached || cached.expires < Date.now()) {
          const data = await api("auth/v3/tenant_access_token/internal", { app_id: accountId, app_secret: appSecret });
          const ttl = typeof data.expire === "number" ? data.expire : 0;
          cached = { token: field(data, "tenant_access_token"), expires: Date.now() + (ttl - 60) * 1000 };
        }
        return cached.token;
      }

      context.provide(service, {
        instance: chat.instance,
        capabilities: { privateOwner: true, acknowledgements: false, replyTo: true, suggestedReplies: "text" },
        async *receive(cancel, onReady, onAccepted) {
          const signal = AbortSignal.any([cancel, lifetime.signal]);
          if (signal.aborted) return;
          // Bound the backlog while PA is busy. A 503 asks the platform to retry.
          const pending: ChannelMessage[] = [];
          let wake: (() => void) | undefined;
          const server = createServer(async (request, response) => {
            function reply(status: number, body = {}) {
              response.writeHead(status, { "content-type": "application/json" });
              response.end(JSON.stringify(body));
            }
            if (request.method !== "POST" || request.url !== "/" + channelId) return reply(404);
            try {
              const data = await readEvent(request, encryptKey, verification);
              if (!data) return reply(403);
              if (data.challenge !== undefined) return reply(200, { challenge: data.challenge });
              const { header, event } = data;
              const sender = fields(event.sender);
              const message = fields(event.message);
              if (header.app_id !== accountId || header.tenant_key !== tenantId ||
                  header.event_type !== "im.message.receive_v1" ||
                  sender.tenant_key !== tenantId || sender.sender_type !== "user" ||
                  fields(sender.sender_id).open_id !== ownerId ||
                  message.chat_type !== "p2p" || message.chat_id !== conversationId ||
                  message.message_type !== "text") return reply(200);
              const id = field(message, "message_id", /^om_[A-Za-z0-9_-]+$/);
              const { text } = fields(JSON.parse(field(message, "content", /\S/)));
              if (typeof text !== "string" || !text.trim() || accepted.has(id)) return reply(200);
              if (pending.length >= 64 || signal.aborted) return reply(503);
              accepted.add(id);
              if (accepted.size > 1024) accepted.delete(accepted.values().next().value!);
              const admitted = chat.message(id, text);
              pending.push(admitted);
              onAccepted?.(admitted);
              wake?.();
              reply(200);
            } catch {
              reply(403);
            }
          });

          const close = () => {
            server.close();
            server.closeAllConnections();
            wake?.();
          };
          signal.addEventListener("abort", close, { once: true });
          try {
            server.listen(port, "127.0.0.1");
            await once(server, "listening", { signal });
            onReady?.();
            while (!signal.aborted) {
              if (!pending.length) await new Promise<void>((resolve) => { wake = resolve; });
              if (!signal.aborted) yield pending.shift()!;
            }
          } catch (error) {
            if (!signal.aborted) throw error;
          } finally {
            signal.removeEventListener("abort", close);
            close();
          }
        },
        async send(address, message) {
          chat.check(address);
          // The native reply endpoint only takes a message ID. Never route an
          // unknown parent ID through it, including after a process restart.
          const parent = message.replyTo && accepted.has(message.replyTo) ? message.replyTo : undefined;
          const path = parent ? `im/v1/messages/${parent}/reply` : "im/v1/messages?receive_id_type=chat_id";
          for (const text of textParts(message)) {
            await api(path, {
              ...(!parent && { receive_id: conversationId }), msg_type: "text", content: JSON.stringify({ text }),
            }, await accessToken());
          }
        },
      });
    },
  });
}

export const feishuPlugin = larkChannel("feishu");
export const larkPlugin = larkChannel("lark");
