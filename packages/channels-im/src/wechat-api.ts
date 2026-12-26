import { randomBytes } from "node:crypto";

// https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md
export const wechatOrigin = "https://ilinkai.weixin.qq.com";
export const wechatId = /^[\w.@+:=-]{1,256}$/;
const protocol = [3, 0, 1];
const version = protocol.reduce((n, part) => n * 256 + part, 0);

export function wechatBaseUrl(value: unknown): string {
  if (typeof value !== "string" || !/^https:\/\/(?:[a-z0-9-]+\.)+weixin\.qq\.com\/?$/i.test(value)) {
    throw new TypeError("微信返回的服务地址无效，请重新扫码。");
  }
  return value.toLowerCase().replace(/\/$/, "");
}

export class WechatApiError extends TypeError {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? "微信授权无效，请重新扫码。" : "微信服务暂时不可用，请稍后重试。");
  }
}

interface Options {
  signal: AbortSignal;
  token?: string;
  body?: object;
  timeoutMs?: number;
}

export async function wechatApi(
  baseUrl: string, path: string, { signal, token, body, timeoutMs = 15_000 }: Options,
): Promise<Record<string, unknown>> {
  const origin = wechatBaseUrl(baseUrl);
  if (!path.startsWith("/ilink/bot/")) throw new TypeError("微信请求路径无效。");
  const timeout = AbortSignal.timeout(timeoutMs);
  const headers: Record<string, string> = {
    "iLink-App-Id": "bot", "iLink-App-ClientVersion": String(version),
  };
  if (body) {
    headers["Content-Type"] = "application/json";
    headers.AuthorizationType = "ilink_bot_token";
    headers["X-WECHAT-UIN"] = Buffer.from(String(randomBytes(4).readUInt32BE())).toString("base64");
    if (token) {
      headers.Authorization = "Bearer " + token;
      body = { ...body, base_info: { channel_version: protocol.join(".") + "/pasa-0.1.0", bot_agent: "Pasa/0.1.0" } };
    }
  }
  try {
    const response = await fetch(origin + path, {
      method: body ? "POST" : "GET", headers, signal: AbortSignal.any([signal, timeout]),
      ...(body && { body: JSON.stringify(body) }), redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new WechatApiError(response.status);
    }
    // Preserve int64 message IDs exactly when converting a batch to channel messages.
    const data = JSON.parse(await response.text(), (key, value, context?: { source?: string }) =>
      key === "message_id" && typeof value === "number" && !Number.isSafeInteger(value) ? context?.source : value);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new WechatApiError(502);
    return data;
  } catch (error) {
    // URL, raw response and transport errors may contain login data or credentials.
    if (error instanceof WechatApiError) throw error;
    if (error instanceof SyntaxError) throw new WechatApiError(502);
    throw new WechatApiError(timeout.aborted ? 408 : 0);
  }
}
