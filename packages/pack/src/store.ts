import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MeshMode, MeshReplyMode } from "@pasa/types";
import { policyOf, type Policy } from "./policy.js";
import type { Credential, Destination } from "./wire.js";

export const token = () => randomBytes(16).toString("hex");
export const secret = () => randomBytes(32).toString("base64url");
export interface NodeConfig {
  nodeId: string; name: string; enabled: boolean; host: string; port: number; discovery: boolean;
}
export type Capability = "consult" | "draft" | "worker";
// expiresAt=0 is an open-ended pairing. Invitations always expire. A quota
// of zero is exhausted, so unlimited grants use a distinct sentinel.
export const unlimited = -1;
export const validAt = (expiresAt: number) => expiresAt === 0 || expiresAt > Date.now();
export const approvalDeadline = (at: number, until: number) => Math.min(at + 86_400_000, until || Infinity);
export interface Target {
  targetId: string;
  workerName: string;
  workspaceWrite?: true;
  binding: string;
}
interface Relation {
  relationId?: string;
  policy?: Policy;
}
export interface Grant extends Credential, Relation {
  consultWorkers?: boolean;
  shareKnowledge?: true;
  meshNested?: true;
  revision?: number;
  hubId?: string;
  capability: Capability;
  targetId?: string; workerName?: string; binding?: string; workspaceWrite?: true;
  targets?: Target[];
  name: string; nodeId?: string; expiresAt: number; duration: number; remaining: number;
}
export type Route = { nodeId: string } & (
  (Destination & { hubId?: never }) | (Credential & { hubId: string })
);
export type Peer = Route & Relation & {
  capability: Capability;
  workerName?: string; workspaceWrite?: true;
  name: string; expiresAt: number; workerId: string;
};
export interface Task {
  capability: Capability; workerName?: string; artifactDigest?: string;
  direction: "in" | "out"; key: string; name: string; grantId: string; traceId: string;
  receivedAt?: number;
  workerGrantId?: string;
  permission?: "readOnly" | "full";
  jobId?: string; remoteJobId?: string; updatedAt: number;
  nodeId?: string; revision?: number; authorizedBy?: "allow" | "owner" | "pa";
  goal?: string; approvalId?: string;
  approvalExpiresAt?: number;
  proposedReply?: string;
  replyMode?: MeshReplyMode;
  accessMode?: MeshMode;
  releaseDecision?: MeshReplyMode | "rejected" | "shared";
  status: "pending" | "reviewing" | "rejected" | "running" | "interrupted" | "busy" | "failed" | "succeeded" | "cancelled" | "cancelling" | "revoked" | "expired";
}

export function initial(): NodeConfig {
  const nodeId = token();
  return { nodeId, name: "Pasa " + nodeId.slice(0, 6), host: "127.0.0.1", port: 43938, discovery: false, enabled: false };
}

// Keep credentials out of settings, prompts and console snapshots. The receipt
// ledger keeps the exact goal only while a local owner decision is outstanding.
export class Ledger {
  private readonly db: DatabaseSync;
  private waiting = 0;
  get pendingCount() { return this.waiting; }
  constructor(directory: string, private changed: (count: number) => void) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, "pack.sqlite");
    closeSync(openSync(file, "a", 0o600));
    this.db = new DatabaseSync(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS answers (key TEXT PRIMARY KEY, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS links (id TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (key TEXT PRIMARY KEY, grantId TEXT NOT NULL, digest TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS pack_latest ON receipts(at DESC);
      CREATE INDEX IF NOT EXISTS pack_link ON receipts(grantId);
      CREATE INDEX IF NOT EXISTS pack_status ON receipts(json_extract(value,'$.status'));
    `);
    this.waiting = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM receipts
      WHERE json_extract(value,'$.direction')='in' AND json_extract(value,'$.status')='pending'`).get()!.n);
    // Upgrade only the policy. A legacy invitation retains its single capability
    // and never acquires shared knowledge or a second credential.
    const old = [...this.list("grant"), ...this.list("peer")].filter(link => !link.policy?.reply);
    if (old.length) this.pair(old.map(link => ({ ...link, policy: policyOf(link) })));
    for (const task of this.tasks(true)) {
      if (task.direction !== "in" || task.status !== "pending" || task.approvalExpiresAt) continue;
      task.replyMode = "owner";
      task.approvalExpiresAt = approvalDeadline(task.updatedAt, this.grant(task.grantId)?.expiresAt ?? 0);
      this.db.prepare("UPDATE receipts SET value=? WHERE key=?").run(JSON.stringify(task), task.key);
    }
  }
  answer(key: string): string | undefined {
    const value = this.db.prepare("SELECT text FROM answers WHERE key=?").get(key);
    return value && String(value.text);
  }
  // A crash must never leave a replayable response with an undecided receipt.
  publish(task: Task, text: string, by: MeshReplyMode) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT OR REPLACE INTO answers VALUES (?,?)").run(task.key, text);
      task.releaseDecision = by;
      this.update(task, "succeeded");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  today() {
    const midnight = new Date().setHours(0, 0, 0, 0);
    return this.db.prepare(`SELECT value FROM receipts
      WHERE at>=? AND json_extract(value,'$.direction')='in'
        AND coalesce(json_extract(value,'$.receivedAt'),at)>=?
      ORDER BY at DESC LIMIT 50`).all(midnight, midnight)
      .map(row => JSON.parse(String(row.value)) as Task).map(t => ({ node: t.name, nodeId: t.nodeId, at: new Date(t.receivedAt ?? t.updatedAt).toISOString(),
        kind: t.capability === "worker" ? "dispatch" : "consult", status: t.status, jobId: t.jobId,
        reply: t.replyMode, releaseDecision: t.releaseDecision }));
  }
  config(): NodeConfig | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE id=1").get();
    return row && JSON.parse(String(row.value));
  }
  hub(): Destination | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE id=2").get();
    return row && JSON.parse(String(row.value));
  }
  setHub(hub?: Destination) {
    if (hub) this.db.prepare("INSERT OR REPLACE INTO settings VALUES(2,?)").run(JSON.stringify(hub));
    else this.db.exec("DELETE FROM settings WHERE id=2");
  }
  configure(cfg: NodeConfig) {
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES(1,?)").run(JSON.stringify(cfg));
  }
  list<T extends "grant" | "peer">(kind: T): (T extends "grant" ? Grant : Peer)[] {
    return this.db.prepare("SELECT value FROM links WHERE kind=?").all(kind).map(r => JSON.parse(String(r.value)));
  }
  link(id: string) {
    return this.db.prepare("SELECT kind,value FROM links WHERE id=?").get(id);
  }
  grant(id: string): Grant | undefined {
    const row = this.link(id);
    return row?.kind === "grant" ? JSON.parse(String(row.value)) : undefined;
  }
  save(link: Peer | Grant) {
    this.db.prepare("INSERT OR REPLACE INTO links VALUES(?,?,?)")
      .run(link.id, "workerId" in link ? "peer" : "grant", JSON.stringify(link));
  }
  pair(links: (Peer | Grant)[]) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const link of links) this.save(link);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  remove(id: string) { this.db.prepare("DELETE FROM links WHERE id=?").run(id); }
  task(key: string): Task | undefined {
    const row = this.db.prepare("SELECT value FROM receipts WHERE key=?").get(key);
    return row && JSON.parse(String(row.value));
  }
  matches(key: string, digest: string) {
    return !!this.db.prepare("SELECT 1 FROM receipts WHERE key=? AND digest=?").get(key, digest);
  }
  // Count across grants and restarts, independent of the console's 100-row history.
  // Use original arrival times so retries, completions and approvals never renew a slot.
  inboundUsage(nodeId: string) {
    const now = Date.now(), since = now - 60_000;
    const counts = this.db.prepare(`
      SELECT count(*) FILTER (WHERE recent) AS recent,
             count(*) FILTER (WHERE recent AND sameNode) AS nodeRecent,
             count(*) FILTER (WHERE pending) AS pending,
             count(*) FILTER (WHERE pending AND sameNode) AS nodePending
      FROM (
        SELECT json_extract(value,'$.nodeId') = ? AS sameNode,
               json_extract(value,'$.receivedAt') > ? AS recent,
               json_extract(value,'$.status') = 'pending' AND json_extract(value,'$.approvalExpiresAt') > ? AS pending
        FROM receipts WHERE (at > ? OR json_extract(value,'$.status') = 'pending')
          AND json_extract(value,'$.direction') = 'in'
      )`).get(nodeId, since, now, since)!;
    return { recent: Number(counts.recent), nodeRecent: Number(counts.nodeRecent),
      pending: Number(counts.pending), nodePending: Number(counts.nodePending) };
  }
  tasks(allPending = false): Task[] {
    const query = allPending
      ? "WHERE json_extract(value,'$.status') IN ('running','cancelling','interrupted','busy','reviewing','pending')"
      : `WHERE key IN (SELECT key FROM receipts ORDER BY at DESC LIMIT 100)
         OR json_extract(value,'$.status') IN ('running','cancelling','reviewing','pending')
         ORDER BY (json_extract(value,'$.status')='pending') DESC, at DESC`;
    return this.db.prepare("SELECT value FROM receipts " + query).all().map(r => JSON.parse(String(r.value)));
  }
  // Keep local job labels after unpairing, without retaining routing credentials.
  formerNames() {
    const rows = this.db.prepare(`SELECT grantId, json_extract(value, '$.name') AS name,
      json_extract(value, '$.workerName') AS workerName FROM receipts
      WHERE json_extract(value,'$.direction')='out' AND NOT EXISTS (SELECT 1 FROM links WHERE id=grantId)
      GROUP BY grantId`).all();
    return rows.map(row => ["pack." + row.grantId, [row.name, row.workerName].filter(Boolean).join(" · ")] as const);
  }
  create(task: Task, digest: string, grant?: Grant) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO receipts VALUES(?,?,?,?,?)").run(task.key, task.grantId, digest, JSON.stringify(task), task.updatedAt);
      if (grant && grant.remaining !== unlimited) this.save({ ...grant, remaining: grant.remaining - 1 });
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  update(task: Task, status: Task["status"]) {
    const delta = task.direction === "in" ? Number(status === "pending") - Number(task.status === "pending") : 0;
    if (status !== "pending") {
      delete task.approvalId;
      delete task.approvalExpiresAt;
      delete task.goal;
      delete task.proposedReply;
    }
    task.status = status;
    task.updatedAt = Date.now();
    this.db.prepare("UPDATE receipts SET value=?, at=? WHERE key=?").run(JSON.stringify(task), task.updatedAt, task.key);
    this.waiting += delta;
    if (delta || task.direction === "out") this.changed(this.waiting);
  }
  close() { this.db.close(); }
}
