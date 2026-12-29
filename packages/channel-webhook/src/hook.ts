import { meshCredential, meshSensitive } from "@pasa/types";

export interface Hook {
  id: string;
  name: string;
  prompt: string;
  provider: "generic" | "github";
  dynamic: boolean;
  workerId?: string;
  recipients: string[];
  enabled: boolean;
}

export type WebhookReply = { text: string; quiet?: boolean; jobId?: string };

export interface WebhookEvent extends Omit<Hook, "id" | "dynamic" | "enabled"> {
  id: string;
  hookId: string;
  traceId: string;
  at: number;
  /** Untrusted JSON, kept separate from the locally configured instructions. */
  external?: string;
  /** Already decided by the PA before the previous host stopped during delivery. */
  reply?: WebhookReply;
}

type Choice = { id: string; name: string; binding?: string };
export interface Options {
  path: string;
  changed?(): void;
  recipients(): Choice[];
  workers(): Choice[];
}

export function object(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input);
}

export function fields(input: unknown, allowed: string[]): asserts input is Record<string, unknown> {
  if (!object(input) || Object.keys(input).some(k => !allowed.includes(k))) {
    throw new TypeError("Webhook 设置有误 / Invalid webhook settings");
  }
}

// Block accidental reflection of credentials, including a different hook's key.
export function hasSecret(text: string) {
  return meshCredential(text) || /pasa_wh_[A-Za-z0-9_-]{43}/.test(text);
}

export function parseReply(input: unknown): WebhookReply {
  fields(input, ["text", "quiet", "jobId"]);
  const { text, quiet, jobId } = input;
  if (typeof text !== "string" || (!text.trim() && !quiet) || meshSensitive(text) || hasSecret(text)
      || (quiet !== undefined && typeof quiet !== "boolean")
      || (jobId !== undefined && (typeof jobId !== "string" || !/^j[1-9]\d*$/.test(jobId)))) {
    throw new TypeError("Webhook 回复不可用 / Invalid webhook reply");
  }
  return { text, ...(quiet !== undefined && { quiet }), ...(jobId && { jobId }) };
}

function required(value: unknown, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || hasSecret(value) || value.includes("\0"))
    throw new TypeError("请检查名称、提示词和密钥 / Check name, prompt and credentials");
  return value.trim();
}

export function binding(hook: Hook, options: Options) {
  const valid = options.recipients();
  const targets = hook.recipients.map(id => valid.find(c => c.id === id));
  const member = hook.workerId ? options.workers().find(c => c.id === hook.workerId) : undefined;
  if (targets.some(c => !c) || (hook.workerId && !member)) return;
  return JSON.stringify([member?.binding, ...targets.map(c => c?.binding)]);
}

export function parseHook(id: string, input: unknown): Hook {
  fields(input, ["id", "name", "prompt", "provider", "dynamic", "workerId", "recipients", "enabled"]);
  const { provider = "generic", dynamic = false, workerId, recipients = ["web"], enabled = true } = input;
  if ((provider !== "generic" && provider !== "github") || typeof dynamic !== "boolean" ||
      (provider === "github" && dynamic) || typeof enabled !== "boolean" ||
      (workerId !== undefined && typeof workerId !== "string") ||
      !Array.isArray(recipients) || !recipients.length || recipients.some(id => typeof id !== "string")) {
    throw new TypeError("Webhook 设置有误 / Invalid webhook settings");
  }
  return {
    id, name: required(input.name, 80), prompt: required(input.prompt, 4000), provider, dynamic,
    ...(workerId && { workerId }), recipients: [...new Set<string>(recipients)], enabled,
  };
}
