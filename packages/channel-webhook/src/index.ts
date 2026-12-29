import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createServiceKey, definePlugin } from "@pasa/types";
import { binding, fields, object, parseHook, parseReply, type Hook, type Options, type WebhookEvent, type WebhookReply } from "./hook.js";
import { receive, RequestError, respond, type Payload, type Stored } from "./http.js";

export type { Hook, WebhookEvent, WebhookReply } from "./hook.js";
type Receiver = (event: WebhookEvent, signal: AbortSignal) => Promise<{ jobId?: string }>;
type Receipt = Pick<WebhookEvent, "id" | "hookId" | "name" | "traceId" | "at"> & {
  status: "pending" | "processing" | "completed" | "failed";
  jobId?: string;
};

type Snapshot = {
  hooks: (Hook & { claimable: boolean })[];
  events: Receipt[];
  recipients: { id: string; name: string }[];
  workers: { id: string; name: string }[];
};
export interface WebhookService {
  snapshot(): Snapshot;
  manage(input: unknown, viaPA?: boolean): Snapshot & { id: string; secret?: string; eventId?: string };
  handle(id: string, req: IncomingMessage, res: ServerResponse): Promise<void>;
  start(callback: Receiver): void;
  valid(event: WebhookEvent): boolean;
  checkpoint(event: WebhookEvent, reply: WebhookReply): void;
  close(): Promise<void>;
}

const token = () => randomBytes(16).toString("hex");
const credential = () => "pasa_wh_" + randomBytes(32).toString("base64url");
const unavailable = () => new TypeError("Webhook 不可用 / Webhook unavailable");
const choice = ({ id, name }: { id: string; name: string }) => ({ id, name });

function open(path: string) {
  if (path !== ":memory:") {
    if (!isAbsolute(path)) throw new TypeError("Expected an absolute webhook database path");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const fd = openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try { fchmodSync(fd, 0o600); } finally { closeSync(fd); }
  }
  const db = new DatabaseSync(path);
  try {
    // Only one local host can recover this ledger. One INSERT is both the
    // deduplication receipt and the durable pending message.
    db.exec(`
      PRAGMA locking_mode = EXCLUSIVE;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS hooks (
        id TEXT PRIMARY KEY, config TEXT NOT NULL, secret TEXT NOT NULL, claimable INTEGER NOT NULL,
        revision INTEGER NOT NULL, binding TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, hookId TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
        traceId TEXT UNIQUE NOT NULL, at INTEGER NOT NULL, delivery TEXT, digest TEXT NOT NULL,
        external TEXT, reply TEXT, jobId TEXT, status TEXT NOT NULL DEFAULT 'pending',
        UNIQUE(hookId, delivery)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_body ON events(hookId, digest);
      CREATE INDEX IF NOT EXISTS events_status ON events(status);
      CREATE INDEX IF NOT EXISTS events_time ON events(at);
      UPDATE events SET status='pending' WHERE status='processing';
    `);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='reply'").get()) {
      db.exec("ALTER TABLE events ADD COLUMN reply TEXT");
    }
    db.exec("COMMIT");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function service(options: Options, db: DatabaseSync): WebhookService {
  let receiver: Receiver | undefined;
  const active = new Map<string, { hookId: string; controller: AbortController; done: Promise<void> }>();
  let timer: NodeJS.Immediate | undefined;
  let closing: Promise<void> | undefined;
  let stopping = false;

  function changed() {
    try { options.changed?.(); } catch { /* An unavailable Web view does not invalidate a durable receipt. */ }
  }

  function load(id: string): Stored | undefined {
    const row = db.prepare("SELECT * FROM hooks WHERE id=?").get(id);
    if (!row) return;
    return { hook: JSON.parse(String(row.config)), secret: String(row.secret),
      revision: Number(row.revision), binding: String(row.binding) };
  }

  function allowed(record: Stored) {
    return !stopping && record.hook.enabled && binding(record.hook, options) === record.binding;
  }

  function valid(event: WebhookEvent) {
    if (stopping || !active.has(event.id)) return false;
    const record = load(event.hookId);
    if (!record || !allowed(record)) return false;
    const { hook } = record;
    return hook.provider === event.provider && hook.name === event.name && hook.prompt === event.prompt &&
      hook.workerId === event.workerId && JSON.stringify(hook.recipients) === JSON.stringify(event.recipients) &&
      !!db.prepare("SELECT 1 FROM events WHERE id=? AND hookId=? AND traceId=? AND revision=? AND status='processing' AND external IS ? AND at=?")
        .get(event.id, hook.id, event.traceId, record.revision, event.external ?? null, event.at);
  }

  // Persist only the final PA decision, never a model action or destination.
  // The immutable first decision is the only one safe to retry after a crash.
  function checkpoint(event: WebhookEvent, reply: WebhookReply) {
    if (!valid(event)) throw unavailable();
    const content = JSON.stringify(parseReply(reply));
    if (!db.prepare("UPDATE events SET reply=?, jobId=? WHERE id=? AND (reply IS NULL OR reply=?)")
        .run(content, reply.jobId ?? null, event.id, content).changes) {
      throw unavailable();
    }
  }

  async function processOne(send: Receiver, row: Record<string, unknown>, signal: AbortSignal) {
    const id = String(row.id), hookId = String(row.hookId);
    let status = "failed", jobId: string | null = null;
    try {
      const record = load(hookId);
      if (!record || row.revision !== record.revision || !allowed(record)) return;
      const { name, provider, prompt, workerId, recipients } = record.hook;
      const event: WebhookEvent = {
        id, hookId, name, provider, prompt, recipients, traceId: String(row.traceId), at: Number(row.at),
        ...(typeof row.reply === "string" && { reply: Object.freeze(parseReply(JSON.parse(row.reply))) }),
        ...(workerId && { workerId }), ...(typeof row.external === "string" && { external: row.external }),
      };
      Object.freeze(recipients);
      const result = await send(Object.freeze(event), signal);
      jobId = result.jobId ?? null;
      if (valid(event)) status = "completed";
    } catch {
      // Do not persist runtime errors, which could contain payload or credentials.
    } finally {
      active.delete(id);
      if (!stopping) {
        db.prepare("UPDATE events SET status=?, jobId=COALESCE(jobId,?), external=NULL, reply=NULL WHERE id=?").run(status, jobId, id);
        changed();
        kick();
      }
    }
  }

  // The PA already serializes decisions. A slow Worker must not hold every
  // subsequent event outside that mailbox. Keep a small bounded set in flight.
  function kick() {
    if (!receiver || timer || stopping) return;
    const send = receiver;
    timer = setImmediate(() => {
      timer = undefined;
      try {
        while (!stopping && active.size < 4) {
          const row = db.prepare("SELECT * FROM events WHERE status='pending' ORDER BY rowid LIMIT 1").get();
          if (!row) return;
          const id = String(row.id), hookId = String(row.hookId);
          db.prepare("UPDATE events SET status='processing' WHERE id=?").run(id);
          const controller = new AbortController();
          const done = Promise.resolve().then(() => processOne(send, row, controller.signal))
            .catch(() => console.warn("Webhook 队列中断 / Webhook queue interrupted"));
          active.set(id, { hookId, controller, done });
          changed();
        }
      } catch { console.warn("Webhook 队列中断 / Webhook queue interrupted"); }
    });
  }

  function accept(record: Stored, payload?: Payload) {
    const { hook } = record;
    if (!allowed(record)) throw new RequestError(403, "unavailable");
    const { key = null, digest = token(), external } = payload ?? {};
    const previous = db.prepare("SELECT id,digest FROM events WHERE hookId=? AND delivery=?").get(hook.id, key)
      ?? (hook.provider === "github" && db.prepare("SELECT id,digest FROM events WHERE hookId=? AND digest=?").get(hook.id, digest));
    if (previous) {
      if (previous.digest !== digest) throw new RequestError(409, "delivery_conflict");
      return { accepted: true, duplicate: true, eventId: String(previous.id) };
    }
    const at = Date.now();
    const busy = db.prepare("SELECT COUNT(*) AS total, SUM(hookId=?) AS perHook FROM events WHERE status IN ('pending','processing')").get(hook.id)!;
    const recent = db.prepare("SELECT COUNT(*) AS total, SUM(hookId=?) AS perHook FROM events WHERE at>=?").get(hook.id, at - 60_000)!;
    if (Number(busy.total) >= 64 || Number(busy.perHook) >= 16 || Number(recent.total) >= 120 || Number(recent.perHook) >= 30) {
      throw new RequestError(429, "busy");
    }
    const eventId = token();
    db.prepare("INSERT INTO events(id,hookId,name,revision,traceId,at,delivery,digest,external) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(eventId, hook.id, hook.name, record.revision, randomUUID(), at, key, digest, external ?? null);
    kick();
    changed();
    return { accepted: true, duplicate: false, eventId };
  }

  function snapshot() {
    const hooks = db.prepare("SELECT config,claimable FROM hooks ORDER BY rowid DESC").all().map(row => ({
      ...JSON.parse(String(row.config)) as Hook, claimable: !!row.claimable,
    }));
    const events = db.prepare("SELECT id,hookId,name,traceId,at,status,jobId FROM events ORDER BY rowid DESC LIMIT 100").all()
      .map(({ jobId, ...event }) => ({ ...event, ...(jobId && { jobId }) } as Receipt));
    return { hooks, events, recipients: options.recipients().map(choice), workers: options.workers().map(choice) };
  }

  function manage(input: unknown, viaPA = false): ReturnType<typeof snapshot> & { id: string; secret?: string; eventId?: string } {
    if (!object(input) || stopping) throw unavailable();
    const { action } = input;
    const saving = action === "save";
    fields(input, saving ? ["action", "hook"] : ["action", "id"]);
    const requested = saving && object(input.hook) ? input.hook.id : input.id;
    const id = saving && requested === undefined ? token() : requested;
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) throw unavailable();
    const old = load(id);
    if (!old && requested !== undefined) throw unavailable();
    if (action === "claim" && !viaPA && old) {
      if (!db.prepare("UPDATE hooks SET claimable=0 WHERE id=? AND claimable=1").run(id).changes) throw unavailable();
      changed();
      return { ...snapshot(), id, secret: old.secret };
    }
    if (action === "test" && old) {
      const sample = old.hook.provider === "github" ? {
        key: null, digest: token(), external: JSON.stringify({
          synthetic: true, action: "completed", repository: { full_name: "example/app" },
          workflow_run: { id: 1, name: "Example CI", head_branch: "main", conclusion: "failure" },
        }),
      } : undefined;
      try { return { id, eventId: accept(old, sample).eventId, ...snapshot() }; }
      catch { throw new TypeError("暂不能测试，请检查配置或稍后再试 / Check settings or retry later"); }
    }
    const renew = !old || action === "rotate";
    const secret = renew ? credential() : old.secret;
    let hook: Hook | undefined, bound: string | undefined;
    if (saving) {
      hook = parseHook(id, input.hook);
      if (old && hook.provider !== old.hook.provider) throw new TypeError("不能切换来源 / Cannot switch provider");
      bound = binding(hook, options);
      if (!bound) throw new TypeError("成员或接收人不可用 / Worker or recipient unavailable");
    } else if (old && (action === "enable" || action === "disable" || action === "rotate")) {
      hook = { ...old.hook, enabled: action === "rotate" ? old.hook.enabled : action === "enable" };
      bound = old.binding;
      if (action === "enable" && binding(hook, options) !== bound) throw unavailable();
    } else if (action !== "delete" || !old) throw unavailable();

    // A new revision never inherits the old revision's pending requests.
    db.exec("BEGIN");
    try {
      if (!hook) db.prepare("DELETE FROM hooks WHERE id=?").run(id);
      else db.prepare(`INSERT INTO hooks(id,config,secret,claimable,revision,binding) VALUES(?,?,?,?,1,?)
        ON CONFLICT(id) DO UPDATE SET config=excluded.config, secret=excluded.secret,
          claimable=CASE WHEN secret=excluded.secret THEN claimable ELSE excluded.claimable END,
          revision=revision+1, binding=excluded.binding`).run(id, JSON.stringify(hook), secret, Number(viaPA), bound!);
      db.prepare("UPDATE events SET status='failed', external=NULL, reply=NULL WHERE hookId=? AND status IN ('pending','processing')").run(id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    for (const task of active.values()) if (task.hookId === id) task.controller.abort("revoked");
    changed();
    return { ...snapshot(), id, ...(renew && !viaPA && { secret }) };
  }

  return {
    snapshot, manage, valid, checkpoint,
    async handle(id: string, req: IncomingMessage, res: ServerResponse) {
      try {
        if (req.method !== "POST") throw new RequestError(405, "method_not_allowed");
        const record = !stopping && load(id);
        if (!record || !record.hook.enabled) throw new RequestError(404, "unavailable");
        const payload = await receive(req, record);
        if (stopping || load(id)?.revision !== record.revision) throw new RequestError(403, "revoked");
        if (!payload) return respond(res, 200, { ignored: true });
        respond(res, 202, accept(record, payload));
      } catch (err) {
        req.resume();
        if (err instanceof RequestError) return respond(res, err.status, { error: err.message });
        respond(res, 503, { error: "unavailable" });
      }
    },
    start(callback: Receiver) {
      if (receiver || stopping) throw unavailable();
      receiver = callback;
      kick();
    },
    close() {
      if (closing) return closing;
      stopping = true;
      clearImmediate(timer);
      const tasks = [...active.values()];
      closing = Promise.all(tasks.map(task => task.done)).then(() => db.close());
      for (const task of tasks) task.controller.abort("shutdown");
      return closing;
    },
  };
}

export const webhookKey = createServiceKey<WebhookService>("pasa.webhooks");

export function webhookPlugin(options: Options) {
  return definePlugin({
    manifest: {
      id: "channel-webhook", version: "0.1.0", apiVersion: "^1.0.0",
      provides: { [webhookKey]: "1.0.0" },
    },
    setup(ctx) {
      const hooks = service(options, open(options.path));
      ctx.onDispose(() => hooks.close());
      ctx.provide(webhookKey, hooks);
    },
  });
}
