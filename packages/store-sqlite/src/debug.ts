import type { DatabaseSync } from "node:sqlite";
import type { DebugStore, PluginContext } from "@pasa/types";

const week = 7 * 24 * 60 * 60 * 1000;

export const debugSchema = `
  CREATE TABLE IF NOT EXISTS debug_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS debug_turns (
    traceId TEXT NOT NULL,
    spanId TEXT NOT NULL,
    at INTEGER NOT NULL,
    request TEXT NOT NULL,
    result TEXT,
    PRIMARY KEY (traceId, spanId)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS debug_by_time ON debug_turns(at);
  CREATE INDEX IF NOT EXISTS debug_running ON debug_turns(at) WHERE result IS NULL;
`;

// Mask recognizable credentials before writing any part of a turn to disk.
export function safeText(value: string) {
  return value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[已隐藏私钥]")
    .replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_[\w-]{20,}|github_pat_[\w-]{16,})/g, "[已隐藏凭据]")
    .replace(/(\b(?:Bearer|Basic)\s+)[\w.~+\/=-]+/gi, "$1[已隐藏凭据]")
    .replace(/(\b(?:[\w-]{1,48}[_-])?(?:api[_-]?key|token|password|secret|cookie|authorization)\b[\\'"]*\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\"[^"\n]*\\"|[^\\\s"'&,;}\]]+)/gi,
      (match, key: string) => {
        const quote = match[key.length];
        const delimiter = quote === '"' || quote === "'" ? quote : quote === "\\" ? '\\"' : "";
        return key + delimiter + "[已隐藏凭据]" + delimiter;
      });
}

export function debugStore(db: DatabaseSync, persistent: boolean, ctx: PluginContext): DebugStore {
  let enabled = db.prepare("SELECT enabled FROM debug_settings WHERE id = 1").get()?.enabled === 1;
  // Keep expired prompt bytes out of SQLite's freelist, including pages moved on finalization.
  const scrubPages = () => db.exec("PRAGMA secure_delete = ON");
  if (enabled || db.prepare("SELECT 1 FROM debug_turns LIMIT 1").get()) scrubPages();
  const remove = db.prepare("DELETE FROM debug_turns WHERE at <= ?");
  const purge = () => remove.run(Date.now() - week);
  purge();
  // The store holds an exclusive instance lock. An unfinished turn here belonged to a previous run.
  db.prepare("UPDATE debug_turns SET result = ? WHERE result IS NULL")
    .run(JSON.stringify({ status: "interrupted", output: "" }));
  const timer = setInterval(() => {
    try { purge(); }
    catch { console.warn("调试历史清理失败，将在下次清理时重试。"); }
  }, 60_000).unref();
  ctx.onDispose(() => clearInterval(timer));

  const begin = db.prepare("INSERT INTO debug_turns(traceId, spanId, at, request) VALUES (?, ?, ?, ?)");
  const finish = db.prepare(`
    UPDATE debug_turns SET result = ?
    WHERE traceId = ? AND spanId = ? AND at = ? AND result IS NULL
  `);
  const lookup = db.prepare(`
    SELECT at, request, result FROM debug_turns WHERE traceId = ? AND spanId = ? AND at > ?
  `);
  return {
    persistent,
    get enabled() { return enabled; },
    setEnabled(value) {
      if (typeof value !== "boolean") throw new TypeError("Expected a debug mode boolean");
      if (value && !enabled) scrubPages();
      db.prepare("INSERT OR REPLACE INTO debug_settings (id, enabled) VALUES (1, ?)").run(Number(value));
      enabled = value;
    },
    inspect(turn) {
      if (!enabled) return;
      const { id, traceId, spanId, actor, runtime, tools, sessionId, jobId, resume } = turn;
      const at = Date.now();
      const instructions = safeText(turn.instructions);
      const input = safeText(turn.input);
      const model = turn.model && safeText(turn.model);
      const effort = turn.effort && safeText(turn.effort);
      begin.run(traceId, spanId, at, JSON.stringify({
        id, actor, runtime, tools, sessionId, jobId, resume, instructions, input,
        model, effort, historyBranch: turn.historyBranch,
        ...((instructions !== turn.instructions || input !== turn.input ||
          model !== turn.model || effort !== turn.effort) && { redacted: true }),
      }));
      // Turning recording off only stops new turns. A late final cannot recreate an expired row.
      return (status, value) => {
        const durationMs = Math.max(0, Date.now() - at);
        if (durationMs >= week) return;
        const output = safeText(value);
        finish.run(JSON.stringify({ status, durationMs, output, ...(output !== value && { redacted: true }) }),
          traceId, spanId, at);
      };
    },
    read(traceId, spanId) {
      const row = lookup.get(traceId, spanId, Date.now() - week);
      if (!row) return;
      const request = JSON.parse(row.request as string);
      const result = row.result === null ? { status: "running", output: "" } : JSON.parse(row.result as string);
      return { traceId, spanId, at: row.at, ...request, ...result };
    },
  };
}
