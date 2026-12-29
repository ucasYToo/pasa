import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hasSecret, object, type Hook } from "./hook.js";

export interface Stored {
  hook: Hook;
  revision: number;
  secret: string;
  binding: string;
}

export class RequestError extends Error {
  constructor(readonly status: number, code: string) { super(code); }
}

function single(req: IncomingMessage, name: string) {
  const values = req.headersDistinct[name];
  if (values && values.length !== 1) throw new RequestError(400, "duplicate_header");
  return values?.[0];
}

async function read(req: IncomingMessage, limit: number) {
  if (Number(req.headers["content-length"]) > limit) throw new RequestError(413, "too_large");
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw new RequestError(413, "too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function json(raw: Buffer) {
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  if (!object(parsed)) throw new RequestError(400, "invalid_json");
  return parsed;
}

function generic(raw: Buffer, dynamic: boolean) {
  if (!raw.length) return;
  const body = json(raw);
  if (!Object.keys(body).length) return;
  if (!dynamic) throw new RequestError(400, "fixed_only");
  if (Object.keys(body).some(key => key !== "prompt" && key !== "data") ||
      ("prompt" in body && (typeof body.prompt !== "string" || body.prompt.length > 4000 || !body.prompt.trim()))) {
    throw new RequestError(400, "invalid_input");
  }
  return JSON.stringify(body);
}

// A failed run can contain commit messages, identities and many URLs. Keep only
// the fields needed to identify the run. Never fetch a URL on the sender's behalf.
function github(raw: Buffer) {
  const { action, workflow_run: run, repository } = json(raw);
  if (action !== "completed" || !object(run) || run.conclusion !== "failure") return;
  if (typeof run.id !== "number" || !Number.isSafeInteger(run.id) || run.id <= 0) {
    throw new RequestError(400, "invalid_run");
  }
  const limited = (v: unknown) => typeof v === "string" ? v.slice(0, 512) : undefined;
  return JSON.stringify({
    action,
    repository: { full_name: object(repository) ? limited(repository.full_name) : undefined },
    workflow_run: {
      id: run.id, conclusion: run.conclusion, name: limited(run.name),
      head_branch: limited(run.head_branch), head_sha: limited(run.head_sha),
      run_attempt: Number.isSafeInteger(run.run_attempt) ? run.run_attempt : undefined,
      html_url: limited(run.html_url),
    },
  });
}

function equals(actual: string | undefined, expected: string) {
  const a = Buffer.from(actual ?? ""), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface Payload {
  key: string | null;
  digest: string;
  external?: string;
}

export async function receive(req: IncomingMessage, record: Stored): Promise<Payload | undefined> {
  const { hook, secret } = record;
  const signed = hook.provider === "github";
  if (!signed && !equals(single(req, "authorization"), "Bearer " + secret)) throw new RequestError(401, "unauthorized");
  const raw = await read(req, signed ? 1024 * 1024 : 16 * 1024);
  if (signed) {
    const expected = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    if (!equals(single(req, "x-hub-signature-256"), expected)) throw new RequestError(401, "unauthorized");
    if (single(req, "x-github-event") !== "workflow_run") return;
  }
  if (raw.length && single(req, "content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new RequestError(415, "expected_json");
  }
  const delivery = single(req, signed ? "x-github-delivery" : "idempotency-key");
  if ((signed && !delivery) || (delivery !== undefined && !/^[\x21-\x7e]{1,200}$/.test(delivery))) {
    throw new RequestError(400, "invalid_delivery_id");
  }
  let external: string | undefined;
  try {
    external = signed ? github(raw) : generic(raw, hook.dynamic);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "invalid_json");
  }
  if (signed && !external) return;
  if (external && hasSecret(external)) throw new RequestError(400, "credential_in_body");
  const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
  // Delivery headers aren't signed by GitHub. The signed bytes are a second,
  // independent replay key. Fixed requests normalize {} and an empty POST.
  return { key: delivery ? hash(delivery) : null, digest: hash(signed ? raw : external ?? ""), ...(external && { external }) };
}

export function respond(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    ...(status >= 400 && { Connection: "close" }),
    ...(status === 429 && { "Retry-After": "60" }),
  }).end(JSON.stringify(body));
}
