import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { toolMetadata, type TraceEvent, type TraceStore } from "@pasa/types";

export const traceSchema = `
  CREATE TABLE IF NOT EXISTS traces (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    occurredAt INTEGER NOT NULL,
    schemaVersion INTEGER NOT NULL DEFAULT 1,
    traceId TEXT NOT NULL,
    spanId TEXT NOT NULL,
    parentSpanId TEXT,
    causationId TEXT,
    sessionId TEXT,
    jobId TEXT,
    actor TEXT NOT NULL,
    plugin TEXT NOT NULL,
    runtime TEXT,
    operation TEXT NOT NULL,
    phase TEXT NOT NULL,
    durationMs REAL,
    usage TEXT,
    toolName TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS traces_by_job ON traces(jobId);
  CREATE INDEX IF NOT EXISTS traces_by_trace ON traces(traceId);
  CREATE INDEX IF NOT EXISTS traces_by_span ON traces(spanId, phase);
`;

const fields = `id, occurredAt, traceId, spanId, parentSpanId, causationId, sessionId, jobId,
                actor, plugin, runtime, operation, phase, durationMs, usage, toolName`;

function toEvent({ usage, toolName, ...row }: Record<string, SQLOutputValue>): TraceEvent {
  return { ...row, ...toolMetadata(toolName), ...(typeof usage === "string" && { usage: JSON.parse(usage) }) } as unknown as TraceEvent;
}

export function traceStore(db: DatabaseSync): TraceStore {
  const insert = db.prepare(`
    INSERT INTO traces (${fields}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING sequence, schemaVersion, ${fields}
  `);
  return {
    append(event) {
      const usage: Record<string, number> = {};
      for (const key of ["inputTokens", "outputTokens", "cachedInputTokens", "costUSD"] as const) {
        const value = event.usage?.[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) usage[key] = value;
      }
      const row = insert.get(
        randomUUID(), Date.now(), event.traceId, event.spanId, event.parentSpanId, event.causationId,
        event.sessionId, event.jobId, event.actor, event.plugin, event.runtime, event.operation,
        event.phase, event.durationMs, Object.keys(usage).length ? JSON.stringify(usage) : null,
        event.operation === "tool" ? toolMetadata(event.toolName).toolName ?? null : null,
      );
      return toEvent(row!);
    },
    list(filter = {}) {
      const clauses = ["sequence > ?"];
      const values: (string | number)[] = [filter.after ?? 0];
      if (filter.openOnly) {
        clauses.push(`phase = 'started' AND NOT EXISTS (
          SELECT 1 FROM traces ending WHERE ending.spanId = traces.spanId AND ending.phase <> 'started'
        )`);
      }
      for (const field of ["jobId", "traceId", "sessionId", "runtime"] as const) {
        const value = filter[field];
        if (value !== undefined) {
          clauses.push(`${field} = ?`);
          values.push(value);
        }
      }
      return db.prepare(`
        SELECT sequence, schemaVersion, ${fields} FROM traces
        WHERE ${clauses.join(" AND ")} ORDER BY sequence
      `).all(...values).map(toEvent);
    },
  };
}
