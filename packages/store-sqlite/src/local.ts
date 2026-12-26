import type { DatabaseSync } from "node:sqlite";
import { sep } from "node:path";
import type { ExternalSession, LocalJournal, PluginContext } from "@pasa/types";
import { safeText } from "./debug.js";

const week = 7 * 24 * 60 * 60 * 1000;

export function localJournal(db: DatabaseSync, persistent: boolean, ctx: PluginContext): LocalJournal {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_sources (
      runtime TEXT PRIMARY KEY, workspace TEXT NOT NULL, command TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS local_steps (
      runtime TEXT NOT NULL, sessionId TEXT NOT NULL, at INTEGER NOT NULL,
      snapshot TEXT NOT NULL, step TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS local_by_session ON local_steps(runtime, sessionId, at);
    CREATE INDEX IF NOT EXISTS local_expiry ON local_steps(at);
  `);
  const horizon = () => Date.now() - week;
  const purge = db.prepare("DELETE FROM local_steps WHERE at <= ?");
  const clean = () => {
    if (db.prepare("SELECT 1 FROM local_steps WHERE at<=? LIMIT 1").get(horizon())) {
      db.exec("PRAGMA secure_delete=ON");
      purge.run(horizon());
    }
  };
  clean();
  const timer = setInterval(() => {
    try { clean(); }
    catch { console.warn("Pasa local session cleanup failed. Will retry in one minute."); }
  }, 60_000).unref();
  ctx.onDispose(() => clearInterval(timer));
  const insert = db.prepare("INSERT INTO local_steps VALUES (?, ?, ?, ?, ?)");
  const latest = new Map<string, ExternalSession>();
  const key = (item: ExternalSession) => JSON.stringify([item.runtime, item.sessionId]);
  for (const row of db.prepare(`SELECT snapshot FROM local_steps WHERE rowid IN
    (SELECT max(rowid) FROM local_steps GROUP BY runtime, sessionId)`).all()) {
    const snapshot: ExternalSession = JSON.parse(String(row.snapshot));
    latest.set(key(snapshot), snapshot);
  }
  const query = db.prepare("SELECT step, json_extract(snapshot, '$.workspace') AS cwd FROM local_steps WHERE runtime=? AND sessionId=? AND at>? ORDER BY rowid");
  return {
    persistent,
    registrations: () => db.prepare("SELECT * FROM local_sources").all().map(row => ({
      runtime: String(row.runtime), workspace: String(row.workspace), command: JSON.parse(String(row.command)),
    })),
    register({ runtime, workspace, command }) {
      db.prepare("INSERT OR REPLACE INTO local_sources VALUES (?, ?, ?)").run(runtime, workspace, JSON.stringify(command));
    },
    forget(runtime) {
      db.prepare("DELETE FROM local_sources WHERE runtime=?").run(runtime);
    },
    append(session, step) {
      const { runtime, machine, sessionId, instanceId, workspace, updatedAt, status } = session;
      const snapshot: ExternalSession = { runtime, machine, sessionId, instanceId, workspace, updatedAt, status, summary: null };
      insert.run(runtime, sessionId, step.at, JSON.stringify(snapshot), JSON.stringify({
        ...step, ...(step.text && { text: safeText(step.text) }), ...(step.detail && { detail: safeText(step.detail) }),
      }));
      latest.set(key(snapshot), snapshot);
    },
    sessions() {
      const cutoff = horizon();
      for (const [id, snapshot] of latest) if (snapshot.updatedAt <= cutoff) latest.delete(id);
      return [...latest.values()];
    },
    read: (runtime, sessionId, root) => query.all(runtime, sessionId, horizon())
      .filter(row => row.cwd === root || String(row.cwd).startsWith(root.endsWith(sep) ? root : root + sep))
      .map(row => JSON.parse(String(row.step))),
  };
}
