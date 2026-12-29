import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import {
  checkStoreKey,
  conversationStoreKey,
  debugStoreKey,
  definePlugin,
  isWorkerRuntimeOverride,
  jobStoreKey,
  localJournalKey,
  memoryStoreKey,
  traceStoreKey,
  type Job,
  type JobReport,
  type JobReview,
  type JobStore,
  type JobSubmission,
} from "@pasa/types";
import { checkSchema, checkStore } from "./checks.js";
import { debugSchema, debugStore } from "./debug.js";
import { localJournal } from "./local.js";
import { traceSchema, traceStore } from "./trace.js";
import { localMemory } from "./memory-files.js";

const schema = `
  -- Keep ownership across commits so a second CLI cannot recover a live worker's jobs.
  PRAGMA locking_mode = EXCLUSIVE;
  BEGIN EXCLUSIVE;
  CREATE TABLE IF NOT EXISTS jobs (
    seq INTEGER PRIMARY KEY,
    id TEXT GENERATED ALWAYS AS ('j' || seq) UNIQUE,
    traceId TEXT NOT NULL,
    goal TEXT NOT NULL,
    key TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'queued'
      CHECK (status IN ('queued', 'running', 'interrupted', 'succeeded', 'failed', 'cancelled')),
    sessionId TEXT,
    sessionScope TEXT,
    output TEXT,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    deliveredAt INTEGER,
    CHECK ((output IS NOT NULL) = (status IN ('succeeded', 'failed', 'cancelled')))
  ) STRICT;
  -- Keep the jobs row unchanged for older clients that use SELECT *.
  CREATE TABLE IF NOT EXISTS job_plans (
    jobId TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    continueFrom TEXT REFERENCES jobs(id),
    etaMinutes INTEGER CHECK (etaMinutes > 0)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS job_reports (
    jobId TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    outcome TEXT NOT NULL CHECK (outcome IN ('done', 'partial', 'blocked', 'unknown')),
    text TEXT NOT NULL CHECK (length(trim(text)) > 0)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS job_reviews (
    jobId TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    review TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS job_retries (
    parentId TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    childId TEXT NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
    CHECK (parentId <> childId)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS conversations (
    scope TEXT PRIMARY KEY, sessionId TEXT NOT NULL
  ) STRICT;
  ${checkSchema}
  ${debugSchema}
  ${traceSchema}
`;

function initialize(db: DatabaseSync): void {
  db.exec(schema);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = 'traceId'").get()) {
    db.exec("ALTER TABLE jobs ADD COLUMN traceId TEXT");
    const assign = db.prepare("UPDATE jobs SET traceId = ? WHERE seq = ?");
    for (const { seq } of db.prepare("SELECT seq FROM jobs").all()) assign.run(randomUUID(), seq!);
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('traces') WHERE name = 'usage'").get()) {
    db.exec("ALTER TABLE traces ADD COLUMN usage TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('traces') WHERE name = 'toolName'").get()) {
    db.exec("ALTER TABLE traces ADD COLUMN toolName TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = 'workerId'").get()) {
    db.exec("ALTER TABLE jobs ADD COLUMN workerId TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('job_plans') WHERE name = 'runtimeOverride'").get()) {
    db.exec("ALTER TABLE job_plans ADD COLUMN runtimeOverride TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('job_plans') WHERE name = 'cwd'").get()) {
    db.exec("ALTER TABLE job_plans ADD COLUMN cwd TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('job_plans') WHERE name = 'permission'").get()) {
    db.exec("ALTER TABLE job_plans ADD COLUMN permission TEXT CHECK (permission IN ('readOnly', 'full'))");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('job_plans') WHERE name = 'externalSource'").get()) {
    db.exec("ALTER TABLE job_plans ADD COLUMN externalSource TEXT CHECK (externalSource IS NULL OR json_valid(externalSource))");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('job_reports') WHERE name = 'retry'").get()) {
    db.exec("ALTER TABLE job_reports ADD COLUMN retry TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('job_reports') WHERE name = 'quiet'").get()) {
    db.exec("ALTER TABLE job_reports ADD COLUMN quiet INTEGER CHECK (quiet IN (0, 1))");
  }
  db.exec("COMMIT");
}

const selectJobs = `
  SELECT jobs.*, p.continueFrom, p.etaMinutes, p.runtimeOverride, p.cwd, p.permission, p.externalSource,
         r.outcome AS reportOutcome, r.text AS reportText, r.retry AS reportRetry,
         r.quiet AS reportQuiet, v.review AS reviewData, link.parentId AS retryOf
  FROM jobs
  LEFT JOIN job_plans p ON p.jobId = jobs.id
  LEFT JOIN job_reports r ON r.jobId = jobs.id
  LEFT JOIN job_reviews v ON v.jobId = jobs.id
  LEFT JOIN job_retries link ON link.childId = jobs.id
`;

// Keep just the stable, host-provided binding. Grant secrets and the Worker’s
// transient retrieval context must never become part of a stored plan.
function binding(source: Job["externalSource"], permission: unknown) {
  if (!source || !permission || !nonempty(source.nodeId) || !nonempty(source.name)
      || !nonempty(source.requestId) || (source.kind !== "consult" && source.kind !== "dispatch"
        && !(source.kind === "webhook" && permission === "readOnly"))) {
    throw new TypeError("Invalid external job binding");
  }
  const { name, nodeId, requestId, kind } = source;
  return { name, nodeId, requestId, kind };
}

function jobFromRow({
  seq, workerId, continueFrom, etaMinutes, runtimeOverride, cwd, permission, externalSource,
  reportOutcome, reportText, reportRetry, reportQuiet, reviewData, retryOf, ...row
}: Record<string, SQLOutputValue>): Job {
  return {
    ...row,
    ...(workerId && { workerId }),
    ...(runtimeOverride !== null && { runtimeOverride }),
    ...(cwd !== null && { cwd }),
    ...(permission !== null && { permission }),
    ...(typeof externalSource === "string" && { externalSource: binding(JSON.parse(externalSource), permission) }),
    ...(continueFrom && { continueFrom }),
    ...(etaMinutes && { etaMinutes }),
    ...(retryOf && { retryOf }),
    ...(typeof reviewData === "string" && { review: JSON.parse(reviewData) }),
    ...(reportOutcome && { report: {
      outcome: reportOutcome, text: reportText,
      ...(typeof reportQuiet === "number" && { quiet: !!reportQuiet }),
      ...(typeof reportRetry === "string" && { retry: JSON.parse(reportRetry) }),
    } }),
  } as unknown as Job;
}

function nonempty(value: unknown): boolean {
  return typeof value === "string" && !!value.trim() && !value.includes("\0");
}

function validId(id: unknown): id is string {
  return typeof id === "string" && /^j[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id.slice(1)));
}

function validateRetry(retry: JobReport["retry"]): void {
  if (!retry || typeof retry !== "object" || Array.isArray(retry)
      || Object.keys(retry).some(key => !["workerId", "goal", "id"].includes(key))
      || ("id" in retry && !validId(retry.id))
      || typeof retry.workerId !== "string" || !/^[A-Za-z0-9._-]+$/.test(retry.workerId)
      || !nonempty(retry.goal)) throw new TypeError("Invalid job retry");
}

function validateReport(report: JobReport | JobReview, review = false): void {
  const fields = review ? ["outcome", "text", "retry", "at", "missing"] : ["outcome", "text", "retry", "quiet"];
  if (!report || typeof report !== "object" || Array.isArray(report)
      || Object.keys(report).some(key => !fields.includes(key))
      || ("quiet" in report && typeof report.quiet !== "boolean")
      || !["done", "partial", "blocked", "unknown"].includes(report.outcome) || !nonempty(report.text)) {
    throw new TypeError("Invalid job report");
  }
  if ("retry" in report) validateRetry(report.retry);
}

function jobStore(db: DatabaseSync): JobStore {
  const insert = db.prepare(`
    INSERT INTO jobs (seq, goal, key, traceId, createdAt, updatedAt, workerId, sessionId, sessionScope)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const plan = db.prepare(`
    INSERT INTO job_plans (jobId, continueFrom, etaMinutes, runtimeOverride, cwd, permission, externalSource)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const byId = db.prepare(selectJobs + " WHERE jobs.id = ?");
  const byKey = db.prepare(selectJobs + " WHERE jobs.key = ?");
  const highest = db.prepare("SELECT COALESCE(MAX(seq), 0) AS latest FROM jobs");

  function latestId(): number {
    return highest.get()!.latest as number;
  }

  function get(id: string): Job | undefined {
    const row = byId.get(id);
    return row && jobFromRow(row);
  }

  function enqueue(goal: string, key?: string, traceId?: string, workerId?: string,
      { id, continueFrom, followUp, etaMinutes, runtimeOverride, cwd, permission, externalSource }: Omit<JobSubmission, "goal" | "key" | "workerId"> = {}): Job {
    if (cwd !== undefined && (!nonempty(cwd) || !isAbsolute(cwd))) throw new TypeError("Invalid Worker directory");
    if (permission !== undefined && permission !== "readOnly" && permission !== "full") throw new TypeError("Invalid Worker permission");
    const origin = externalSource === undefined ? undefined : JSON.stringify(binding(externalSource, permission));
    const source = continueFrom === undefined ? undefined : get(continueFrom);
    if (followUp && !source) throw new Error("A result follow-up requires a prior job");
    if (continueFrom !== undefined) {
      // Resume the original external request by ID. Never borrow its session
      // for another job, or a private local session for a remote requester.
      if (source?.status !== "succeeded" || source.externalSource || externalSource
          || (source.permission && permission && permission !== source.permission)
          || (followUp === true
            ? !workerId || source.sessionId || source.sessionScope || source.runtimeOverride || source.cwd || !source.output
            : !source.sessionId || !source.sessionScope)
          || (runtimeOverride !== undefined && runtimeOverride !== source.runtimeOverride)
          || (cwd !== undefined && cwd !== source.cwd)
          || (workerId !== undefined && workerId !== source.workerId)) {
        throw new Error("Cannot continue without a completed session on the same Worker, runtime and directory");
      }
      workerId = source.workerId;
      runtimeOverride = source.runtimeOverride;
      cwd = source.cwd;
      permission ??= source.permission;
    }
    if (runtimeOverride !== undefined && !isWorkerRuntimeOverride(runtimeOverride)) throw new Error("Invalid Worker runtime");
    if (etaMinutes !== undefined && (!Number.isSafeInteger(etaMinutes) || etaMinutes <= 0)) {
      throw new Error("Invalid job ETA");
    }
    // Resolve replays before allocating. Ignored inserts must not consume a PA-visible number.
    const row = key === undefined ? undefined : byKey.get(key);
    if (row) {
      const prior = jobFromRow(row);
      if (prior.goal !== goal || prior.workerId !== workerId || prior.continueFrom !== continueFrom || prior.runtimeOverride !== runtimeOverride
          || prior.permission !== permission || JSON.stringify(prior.externalSource) !== origin
          || (externalSource && traceId !== undefined && traceId !== prior.traceId)
          || prior.cwd !== cwd || prior.etaMinutes !== etaMinutes || (id !== undefined && (id !== prior.id || traceId !== prior.traceId))) {
        throw new Error("Idempotency key already used for a different goal or job");
      }
      return prior;
    }
    const next = latestId() + 1;
    if (id !== undefined && id !== "j" + next) throw new Error("Expected next job ID j" + next);
    const now = Date.now();
    insert.run(next, goal, key ?? null, traceId ?? randomUUID(), now, now, workerId ?? null,
      source?.sessionId ?? null, source?.sessionScope ?? null);
    if (continueFrom || etaMinutes || runtimeOverride || cwd || permission) {
      plan.run("j" + next, continueFrom ?? null, etaMinutes ?? null, runtimeOverride ?? null, cwd ?? null, permission ?? null, origin ?? null);
    }
    return get("j" + next)!;
  }

  function transaction<T>(operation: () => T): T {
    db.exec("BEGIN");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    latestId,
    enqueue,
    enqueueBatch(requests, traceId) {
      const first = requests[0]?.id;
      return transaction(() => requests.map((request, index) => {
        if (first === undefined ? request.id !== undefined
          : !validId(first) || request.id !== "j" + (Number(first.slice(1)) + index)) {
          throw new Error("Expected consecutive job IDs");
        }
        return enqueue(request.goal, request.key, traceId, request.workerId, request);
      }));
    },
    enqueueRetry(id, workerId, goal, expectedId) {
      const expected = expectedId === undefined ? {} : { id: expectedId };
      validateRetry({ workerId, goal, ...expected });
      return transaction(() => {
        const parent = get(id);
        if (!parent || parent.externalSource || parent.retryOf || parent.deliveredAt !== null
            || (parent.status !== "succeeded" && parent.status !== "failed")) {
          throw new Error("Job is not eligible for retry");
        }
        const existing = db.prepare("SELECT childId FROM job_retries WHERE parentId = ?").get(id);
        if (existing) {
          if (expectedId !== undefined && existing.childId !== expectedId) throw new Error("Conflicting retry ID");
          return get(existing.childId as string)!;
        }
        // The link owns retry uniqueness. Leave the caller's idempotency key space untouched.
        const child = enqueue(goal, undefined, parent.traceId, workerId, {
          ...expected,
          ...(parent.permission && { permission: parent.permission }),
          ...(workerId === parent.workerId && parent.cwd && { cwd: parent.cwd }),
        });
        db.prepare("INSERT INTO job_retries (parentId, childId) VALUES (?, ?)").run(id, child.id);
        return { ...child, retryOf: id };
      });
    },
    get,
    list() {
      return db.prepare(selectJobs + " ORDER BY seq").all().map(jobFromRow);
    },
    claim(id) {
      return db.prepare(`
        UPDATE jobs SET status = 'running', updatedAt = ? WHERE id = ? AND status = 'queued'
      `).run(Date.now(), id).changes === 1;
    },
    bindSession(id, sessionId, scope) {
      const result = db.prepare(`
        UPDATE jobs SET sessionId = ?, sessionScope = ?, updatedAt = ? WHERE id = ? AND status = 'running'
      `).run(sessionId, scope, Date.now(), id);
      if (!result.changes) throw new Error(`Job "${id}" is not running`);
    },
    finish(id, outcome, output) {
      return db.prepare(`
        UPDATE jobs SET status = ?, output = ?, updatedAt = ?
        WHERE id = ? AND (status = 'running' OR (? = 'cancelled' AND status IN ('queued', 'interrupted')))
      `).run(outcome, output, Date.now(), id, outcome).changes === 1;
    },
    interrupt(id) {
      return db.prepare("UPDATE jobs SET status = 'interrupted', updatedAt = ? WHERE id = ? AND status = 'running'")
        .run(Date.now(), id).changes === 1;
    },
    recover() {
      // A queued Webhook job also needs a new live authorization on recovery.
      // Keep it inactive if its owner has since removed the Hook or target.
      db.prepare(`UPDATE jobs SET status = 'interrupted', updatedAt = ? WHERE status = 'running'
        OR (status = 'queued' AND id IN (
          SELECT jobId FROM job_plans WHERE json_extract(externalSource, '$.kind') = 'webhook'
        ))`).run(Date.now());
    },
    requeue(id) {
      return db.prepare(`
        UPDATE jobs SET status = 'queued', updatedAt = ? WHERE id = ? AND status = 'interrupted'
      `).run(Date.now(), id).changes === 1;
    },
    pendingDeliveries() {
      return db.prepare(selectJobs + " WHERE output IS NOT NULL AND deliveredAt IS NULL ORDER BY seq")
        .all().map(jobFromRow);
    },
    saveReview(id, review) {
      validateReport(review, true);
      if (!Number.isSafeInteger(review.at) || review.at < 0 || ("missing" in review && !nonempty(review.missing))) {
        throw new TypeError("Invalid job review");
      }
      db.prepare(`
        INSERT INTO job_reviews (jobId, review)
        SELECT id, ? FROM jobs WHERE id = ? AND output IS NOT NULL AND deliveredAt IS NULL
        ON CONFLICT(jobId) DO NOTHING
      `).run(JSON.stringify(review), id);
      const job = get(id);
      if (!job?.review || job.deliveredAt !== null) throw new Error("Job is not awaiting delivery");
      return job;
    },
    saveReport(id, report) {
      validateReport(report);
      // One guarded write. Retrying delivery must never replace a previously saved report.
      db.prepare(`
        INSERT INTO job_reports (jobId, outcome, text, retry, quiet)
        SELECT id, ?, ?, ?, ? FROM jobs WHERE id = ? AND output IS NOT NULL AND deliveredAt IS NULL
        ON CONFLICT(jobId) DO NOTHING
      `).run(report.outcome, report.text, report.retry ? JSON.stringify(report.retry) : null,
        report.quiet === undefined ? null : Number(report.quiet), id);
      const job = get(id);
      if (!job?.report || job.deliveredAt !== null) throw new Error("Job is not awaiting delivery");
      return job;
    },
    acknowledge(id) {
      db.prepare(`
        UPDATE jobs SET deliveredAt = ? WHERE id = ? AND output IS NOT NULL AND deliveredAt IS NULL
      `).run(Date.now(), id);
    },
  };
}

export const sqliteStorePlugin = definePlugin({
  manifest: {
    id: "store-sqlite",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    provides: {
      [checkStoreKey]: "1.0.0",
      [debugStoreKey]: "1.0.0",
      [jobStoreKey]: "1.0.0",
      [localJournalKey]: "1.0.0",
      [memoryStoreKey]: "1.1.0",
      [conversationStoreKey]: "1.0.0",
      [traceStoreKey]: "1.0.0",
    },
  },
  schema: {
    parse(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).some((key) => key !== "path")) {
        throw new TypeError("Expected a SQLite configuration with an optional path");
      }
      const path = "path" in input ? input.path : ".pasa/pasa.sqlite";
      if (typeof path !== "string" || !path.trim()) throw new TypeError("Expected a non-empty SQLite path");
      return { path };
    },
  },
  setup(ctx, { path }) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    ctx.onDispose(() => db.close());
    initialize(db);

    ctx.provide(checkStoreKey, checkStore(db));
    ctx.provide(debugStoreKey, debugStore(db, path !== ":memory:", ctx));
    ctx.provide(jobStoreKey, jobStore(db));
    ctx.provide(localJournalKey, localJournal(db, path !== ":memory:", ctx));
    ctx.provide(traceStoreKey, traceStore(db));
    ctx.provide(memoryStoreKey, localMemory(path));
    ctx.provide(conversationStoreKey, {
      get(scope) {
        const row = db.prepare("SELECT sessionId FROM conversations WHERE scope = ?").get(scope);
        return row?.sessionId as string | undefined;
      },
      set(scope, sessionId) {
        db.prepare(`
          INSERT INTO conversations (scope, sessionId) VALUES (?, ?)
          ON CONFLICT(scope) DO UPDATE SET sessionId = excluded.sessionId
        `).run(scope, sessionId);
      },
      clear(scope) {
        db.prepare("DELETE FROM conversations WHERE scope = ?").run(scope);
      },
    });
  },
});
