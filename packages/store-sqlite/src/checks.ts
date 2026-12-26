import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { Check, CheckStore } from "@pasa/types";

export const checkSchema = `
  CREATE TABLE IF NOT EXISTS checks (
    seq INTEGER PRIMARY KEY, id TEXT GENERATED ALWAYS AS ('r' || seq) UNIQUE,
    traceId TEXT NOT NULL UNIQUE, sessionId TEXT NOT NULL, question TEXT NOT NULL,
    key TEXT NOT NULL, createdAt INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    reply TEXT
  ) STRICT;
`;

function fromRow({ seq, ...row }: Record<string, SQLOutputValue>): Check {
  return row as unknown as Check;
}

export function checkStore(db: DatabaseSync): CheckStore {
  return {
    create(request) {
      const row = db.prepare(`INSERT INTO checks (traceId, sessionId, question, key, createdAt)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(traceId) DO UPDATE SET key = excluded.key
          WHERE key = excluded.key AND question = excluded.question RETURNING *`)
        .get(request.traceId, request.sessionId, request.question, request.key, Date.now());
      if (!row) throw new Error("Conflicting verification request");
      return fromRow(row);
    },
    get(id) {
      const row = db.prepare("SELECT * FROM checks WHERE id = ?").get(id);
      return row && fromRow(row);
    },
    list: () => db.prepare("SELECT * FROM checks ORDER BY seq").all().map(fromRow),
    ready(id, reply) {
      db.prepare("UPDATE checks SET status = 'ready', reply = ? WHERE id = ? AND status = 'pending'").run(reply, id);
    },
    sent(id) {
      db.prepare("UPDATE checks SET status = 'sent' WHERE id = ? AND status = 'ready'").run(id);
    },
    cancel: (id) => !!db.prepare("UPDATE checks SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(id).changes,
  };
}
