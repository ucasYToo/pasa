import type { ChannelAddress, ChannelInstance, ChannelReply } from "@pasa/types";

type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

export function config(input: unknown, keys: string[]): Fields {
  const values = fields(input);
  if (Object.keys(values).some((key) => !keys.includes(key))) throw new TypeError("Unknown IM configuration field");
  return values;
}

export function field(values: Fields, key: string, pattern = /^\S+$/): string {
  const value = values[key];
  if (typeof value !== "string" || !pattern.test(value)) throw new TypeError(`Invalid IM ${key}`);
  return value;
}

export function secret(values: Fields, key: string, fallback: string): string {
  const name = values[key] === undefined ? fallback : field(values, key, /^[A-Za-z_][A-Za-z_0-9]*$/);
  const value = process.env[name]?.trim();
  if (!value) throw new TypeError(`Missing IM credential in environment variable ${name}`);
  return value;
}

export function ownerChat(instance: ChannelInstance, ownerId: string, conversationId: string) {
  const address = Object.freeze({ ...instance, conversationId });
  const from = Object.freeze({ ...instance, externalUserId: ownerId });
  return {
    instance: Object.freeze(instance),
    message: (id: string, text: string) => ({ id, address, from, text }),
    check(target: ChannelAddress) {
      if (target.channelId !== instance.channelId || target.accountId !== instance.accountId ||
          target.tenantId !== instance.tenantId || target.conversationId !== conversationId) {
        throw new Error("IM address does not match the configured private chat");
      }
    },
  };
}

export function* textParts({ text, suggestedReplies }: ChannelReply): Generator<string> {
  if (suggestedReplies?.length) {
    text += "\n\n可复制后发送\n" + suggestedReplies.map(({ label, text }) => `· ${label}　${text}`).join("\n");
  }
  if (!text.trim()) throw new TypeError("Empty IM reply");
  // Leave room for JSON escaping on Lark. Don't split a UTF-16 surrogate pair.
  while (text.length > 3500) {
    const end = /[\uD800-\uDBFF]/.test(text.charAt(3499)) ? 3499 : 3500;
    yield text.slice(0, end);
    text = text.slice(end);
  }
  yield text;
}

export async function post(url: string, body: Fields, signal: AbortSignal, token?: string): Promise<Fields> {
  // Fetch errors can contain the Telegram endpoint, whose path includes the bot token.
  try {
    const response = await fetch(url, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
      redirect: "error",
    });
    if (response.ok) return fields(await response.json());
    await response.body?.cancel();
    throw new Error();
  } catch {
    throw new Error("IM service request failed");
  }
}
