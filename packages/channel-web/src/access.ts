import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt);
const lifetime = 12 * 60 * 60;
interface Session {
  origin: string;
  expires: number;
  streams: Set<ServerResponse>;
  timer: NodeJS.Timeout;
}

export interface WebAccessOptions {
  host: "127.0.0.1" | "0.0.0.0";
  origin?: string;
  password: string;
}

// Local mode retains its exact Host check. A password-protected proxy must
// preserve the configured public Host. Never infer trust from forwarded headers.
export function requestOrigin(req: IncomingMessage, port: number, access?: ConsoleAccess, provider = false) {
  const { host, origin } = req.headers;
  if (!host) return;
  const expected = access?.origin || "http://" + host;
  if (access?.origin) {
    if (host !== new URL(expected).host) return;
  } else {
    if (access?.host !== "0.0.0.0" && host !== (port === 80 ? "127.0.0.1" : "127.0.0.1:" + port)) return;
    if (!/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(host)) return;
    try {
      const url = new URL(expected);
      if (url.origin !== expected || Number(url.port || 80) !== port) return;
    } catch { return; }
  }
  if (origin !== undefined && origin !== expected) return;
  if (access && req.method === "POST" && !origin && !provider) return;
  return expected;
}

// One console password per process. The verifier and sessions survive an
// in-process settings reload, without going into plugin config or PA context.
export class ConsoleAccess {
  readonly host: WebAccessOptions["host"];
  readonly origin: string | undefined;
  readonly #salt = randomBytes(16);
  readonly #verifier: Buffer;
  readonly #sessions = new Map<string, Session>();
  readonly #errors = new Map<string, { count: number; reset: number }>();
  #checking = 0;

  constructor({ host, origin, password }: WebAccessOptions) {
    if ((host !== "127.0.0.1" && host !== "0.0.0.0") || typeof password !== "string" ||
        [...password].length < 12 || !password.trim() || /[\r\n\0]/.test(password) || Buffer.byteLength(password) > 1024) {
      throw new TypeError("Invalid Web access options");
    }
    if (origin !== undefined && (!origin.startsWith("https://") || new URL(origin).origin !== origin)) {
      throw new TypeError("Expected a public HTTPS origin");
    }
    this.host = host;
    this.origin = origin;
    this.#verifier = scryptSync(password, this.#salt, 32);
  }

  #name(port: number) {
    return (this.origin ? "__Host-" : "") + "pasa_session_" + port;
  }

  #cookie(port: number, id: string, age: number) {
    return this.#name(port) + "=" + id + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + age + (this.origin ? "; Secure" : "");
  }

  #revoke(id: string) {
    const session = this.#sessions.get(id);
    if (!session) return;
    this.#sessions.delete(id);
    clearTimeout(session.timer);
    for (const stream of session.streams) stream.end("event: signed-out\ndata: logout\n\n");
  }

  session(req: IncomingMessage, origin: string, port: number) {
    const prefix = this.#name(port) + "=";
    const id = req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(prefix))?.slice(prefix.length);
    const session = id && this.#sessions.get(id);
    if (!session || session.origin !== origin) return;
    if (session.expires <= Date.now()) { this.#revoke(id); return; }
    return { id, streams: session.streams };
  }

  logout(res: ServerResponse, port: number, id: string) {
    this.#revoke(id);
    res.setHeader("Set-Cookie", this.#cookie(port, "", 0));
    res.end("{}");
  }

  async login(req: IncomingMessage, res: ServerResponse, origin: string, port: number) {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) {
      body += chunk;
      if (body.length > 8192) throw new TypeError();
    }
    const value: unknown = JSON.parse(body);
    if (!value || typeof value !== "object" || !("password" in value) || typeof value.password !== "string" ||
        Buffer.byteLength(value.password) > 1024) throw new TypeError();
    const address = req.socket.remoteAddress || "unknown";
    const prior = this.#errors.get(address);
    const now = Date.now();
    const failures = prior && prior.reset > now ? prior : { count: 0, reset: now + 60_000 };
    if (failures.count >= 8 || this.#checking >= 3) {
      res.setHeader("Retry-After", failures.count >= 8 ? Math.ceil((failures.reset - now) / 1000) : 1);
      res.writeHead(429).end("{}");
      return;
    }
    if (prior !== failures) {
      if (this.#errors.size >= 1024) this.#errors.delete(this.#errors.keys().next().value!);
      this.#errors.set(address, failures);
    }
    this.#checking++;
    try {
      const key = await deriveKey(value.password, this.#salt, 32) as Buffer;
      if (!timingSafeEqual(this.#verifier, key)) {
        failures.count++;
        res.writeHead(401).end("{}");
        return;
      }
    } finally { this.#checking--; }
    this.#errors.delete(address);
    const old = this.session(req, origin, port);
    if (old) this.#revoke(old.id);
    if (this.#sessions.size >= 64) this.#revoke(this.#sessions.keys().next().value!);
    const id = randomBytes(32).toString("base64url");
    const timer = setTimeout(() => this.#revoke(id), lifetime * 1000).unref();
    this.#sessions.set(id, { origin, expires: Date.now() + lifetime * 1000, streams: new Set(), timer });
    res.setHeader("Set-Cookie", this.#cookie(port, id, lifetime));
    res.end("{}");
  }
}
