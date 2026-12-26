import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobStoreKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-reports-"));
  const path = join(dir, "state.sqlite");
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    async open() {
      await kernel.start(profile({ id: "store-sqlite", config: { path } }));
      return kernel.get(jobStoreKey);
    },
    close: () => kernel.stop(),
    legacy(callback) {
      const db = new DatabaseSync(path);
      try { return callback(db); } finally { db.close(); }
    },
  };
}

const report = { outcome: "partial", text: "完成了前两项。\n第三项尚缺资料。" };
const review = { outcome: "blocked", text: "需要查询资料", at: 1720000000000, missing: "lookup" };
const retry = { workerId: "research", goal: "补齐第三项资料" };

test("older jobs migrate without altering legacy rows, raw output or delivery acknowledgements", async t => {
  const db = await fixture(t);
  const old = db.legacy(sql => {
    sql.exec("CREATE TABLE jobs (" +
      "seq INTEGER PRIMARY KEY, id TEXT GENERATED ALWAYS AS ('j' || seq) UNIQUE, traceId TEXT NOT NULL, " +
      "goal TEXT NOT NULL, key TEXT UNIQUE, status TEXT NOT NULL, sessionId TEXT, sessionScope TEXT, " +
      "output TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, deliveredAt INTEGER, workerId TEXT) STRICT");
    const insert = sql.prepare("INSERT INTO jobs (traceId, goal, status, output, createdAt, updatedAt, deliveredAt) " +
      "VALUES (?, 'sample', 'succeeded', 'raw output', 100, 200, ?)");
    insert.run("t1", null);
    insert.run("t2", 300);
    return sql.prepare("SELECT * FROM jobs ORDER BY seq").all();
  });
  const store = await db.open();
  assert.deepEqual(store.pendingDeliveries().map(j => j.id), ["j1"]);
  assert.ok(store.list().every(j => !("report" in j)));
  store.saveReport("j1", report);
  assert.throws(() => store.saveReport("j2", report), /awaiting delivery/);
  await db.close();
  db.legacy(sql => {
    assert.deepEqual(sql.prepare("SELECT * FROM jobs ORDER BY seq").all(), old);
    sql.exec("UPDATE jobs SET deliveredAt = 400 WHERE id = 'j1' AND deliveredAt IS NULL");
  });
  const reopened = await db.open();
  assert.deepEqual(reopened.pendingDeliveries(), []);
  assert.deepEqual(reopened.get("j1").report, report);
  assert.equal(reopened.get("j1").deliveredAt, 400);
  assert.equal(reopened.get("j2").deliveredAt, 300);
});

test("the first report survives delivery retries, restarts and duplicate job submissions", async t => {
  const db = await fixture(t);
  const store = await db.open();
  const input = { goal: "collect", key: "same", workerId: "alpha" };
  const [job] = store.enqueueBatch([input], "trace-1");
  store.claim(job.id);
  store.bindSession(job.id, "session", "runtime");
  store.finish(job.id, "succeeded", "Worker: first and second only\n'quoted'");
  const before = store.get(job.id);
  const expected = { ...before, report };
  assert.deepEqual(store.saveReport(job.id, report), expected);
  assert.deepEqual(store.saveReport(job.id, { outcome: "done", text: "different" }), expected);
  await db.close();

  const reopened = await db.open();
  reopened.recover();
  assert.deepEqual(reopened.pendingDeliveries(), [expected]);
  assert.deepEqual(reopened.list(), [expected]);
  assert.deepEqual(reopened.enqueue(input.goal, input.key, "trace-2", input.workerId), expected);
  assert.deepEqual(reopened.enqueueBatch([input], "trace-3"), [expected]);
  assert.deepEqual(reopened.saveReport(job.id, { outcome: "unknown", text: "retry" }), expected);
  reopened.acknowledge(job.id);
  assert.throws(() => reopened.saveReport(job.id, report), /awaiting delivery/);
  await db.close();

  const delivered = await db.open();
  assert.deepEqual(delivered.pendingDeliveries(), []);
  assert.deepEqual(delivered.get(job.id).report, report);
  assert.ok(delivered.get(job.id).deliveredAt);
});

test("unknown, queued, running, interrupted and delivered jobs cannot receive a report", async t => {
  const store = await (await fixture(t)).open();
  assert.throws(() => store.saveReport("missing", report), /awaiting delivery/);
  const { id } = store.enqueue("test");
  for (const status of ["queued", "running", "interrupted", "succeeded"]) {
    if (status === "running") store.claim(id);
    if (status === "interrupted") store.recover();
    if (status === "succeeded") {
      store.requeue(id);
      store.claim(id);
      store.finish(id, "succeeded", "done");
      store.acknowledge(id);
    }
    const before = store.get(id);
    assert.equal(before.status, status);
    assert.throws(() => store.saveReport(id, report), /awaiting delivery/);
    assert.throws(() => store.saveReview(id, review), /awaiting delivery/);
    assert.throws(() => store.enqueueRetry(id, retry.workerId, retry.goal), /eligible/);
    assert.deepEqual(store.get(id), before);
  }
});

test("malformed reports never persist and PA outcomes remain independent of execution status", async t => {
  const store = await (await fixture(t)).open();
  for (const [status, outcome] of [
    ["succeeded", "done"], ["succeeded", "partial"], ["failed", "blocked"], ["cancelled", "unknown"],
  ]) {
    const { id } = store.enqueue("sample");
    store.claim(id);
    store.finish(id, status, "");
    const before = store.get(id);
    for (const bad of [
      null, [], "text", {}, { outcome }, { text: "text" }, { ...report, extra: "private" },
      { ...report, outcome: "succeeded" }, { ...report, text: 5 }, { ...report, text: " \n " }, { ...report, text: "a\0b" },
    ]) assert.throws(() => store.saveReport(id, bad), TypeError);
    assert.deepEqual(store.get(id), before);
    const receipt = { outcome, text: "sample" };
    assert.deepEqual(store.saveReport(id, receipt), { ...before, report: receipt });
  }
  assert.deepEqual(store.pendingDeliveries().map(j => j.report.outcome), ["done", "partial", "blocked", "unknown"]);
});

test("an existing job_reports table gains nullable retry decisions without losing saved reports", async t => {
  const db = await fixture(t);
  const current = await db.open();
  for (const key of ["old", "new"]) {
    const { id } = current.enqueue(key, key);
    current.claim(id);
    current.finish(id, "succeeded", "worker");
  }
  const previous = current.saveReport("j1", report);
  await db.close();
  db.legacy(sql => sql.exec(`
    DROP TABLE job_reviews;
    DROP TABLE job_retries;
    ALTER TABLE job_reports DROP COLUMN retry;
  `));
  const migrated = await db.open();
  assert.deepEqual(migrated.get("j1"), previous);
  assert.deepEqual(migrated.saveReport("j1", { ...report, retry }), previous);
  migrated.saveReview("j2", review);
  const saved = migrated.saveReport("j2", { ...report, retry });
  await db.close();
  assert.deepEqual((await db.open()).pendingDeliveries(), [previous, saved]);
});

test("review, decision and child each survive a restart and never create a second retry", async t => {
  const db = await fixture(t);
  let store = await db.open();
  const { id, traceId } = store.enqueue("collect", "initial", "trace-A", "alpha");
  store.claim(id);
  store.finish(id, "failed", "raw worker output");
  const raw = store.get(id);
  const reviewed = store.saveReview(id, review);
  assert.deepEqual(reviewed, { ...raw, review });
  await db.close();

  store = await db.open();
  assert.deepEqual(store.pendingDeliveries(), [reviewed]);
  assert.deepEqual(store.saveReview(id, { ...review, text: "late review" }), reviewed);
  const decided = store.saveReport(id, { ...report, retry });
  assert.deepEqual(decided, { ...raw, review, report: { ...report, retry } });
  await db.close();

  store = await db.open();
  assert.deepEqual(store.pendingDeliveries(), [decided]);
  assert.deepEqual(store.saveReport(id, report), decided);
  const plan = store.get(id).report.retry;
  const child = store.enqueueRetry(id, plan.workerId, plan.goal);
  assert.notEqual(child.id, id);
  assert.equal(child.traceId, traceId);
  assert.equal(child.retryOf, id);
  assert.equal(child.status, "queued");
  assert.equal(child.workerId, plan.workerId);
  assert.equal(child.goal, plan.goal);
  assert.equal(child.key, null);
  assert.deepEqual(store.enqueueRetry(id, "other", "different"), child);
  await db.close();

  store = await db.open();
  store.recover();
  assert.deepEqual(store.list(), [decided, child]);
  assert.deepEqual(store.enqueueRetry(id, plan.workerId, plan.goal), child);
  assert.ok(store.claim(child.id));
  assert.ok(store.finish(child.id, "succeeded", "completed retry"));
  const finished = store.get(child.id);
  assert.equal(finished.retryOf, id);
  assert.deepEqual(store.pendingDeliveries(), [decided, finished]);
  assert.deepEqual(store.enqueueRetry(id, plan.workerId, plan.goal), finished);
  assert.throws(() => store.enqueueRetry(child.id, "other", "again"), /eligible/);
  store.acknowledge(id);
  assert.throws(() => store.enqueueRetry(id, "other", "again"), /eligible/);
  assert.deepEqual(store.pendingDeliveries(), [finished]);
  assert.equal(store.list().length, 2);
  assert.notEqual(store.enqueue("manual", "retry:" + id).id, child.id);
});

test("a failed retry link rolls back its child and leaves the original decision recoverable", async t => {
  const db = await fixture(t);
  let store = await db.open();
  const { id } = store.enqueue("original");
  store.claim(id);
  store.finish(id, "succeeded", "partial output");
  store.saveReview(id, review);
  const parent = store.saveReport(id, { ...report, retry });
  await db.close();
  db.legacy(sql => sql.exec(`
    CREATE TRIGGER fail_link BEFORE INSERT ON job_retries
    BEGIN SELECT RAISE(ABORT, 'synthetic link failure'); END;
  `));
  store = await db.open();
  assert.throws(() => store.enqueueRetry(id, retry.workerId, retry.goal), /synthetic link failure/);
  assert.deepEqual(store.list(), [parent]);
  await db.close();
  db.legacy(sql => sql.exec("DROP TRIGGER fail_link"));
  store = await db.open();
  const child = store.enqueueRetry(id, retry.workerId, retry.goal);
  assert.deepEqual(store.list(), [parent, child]);
  assert.equal(child.retryOf, id);
});

test("invalid assessments and decisions are rejected, and cancelled or missing parents cannot retry", async t => {
  const store = await (await fixture(t)).open();
  const { id } = store.enqueue("original");
  store.claim(id);
  store.finish(id, "succeeded", "partial");
  const before = store.get(id);
  for (const bad of [null, report, { ...review, at: -1 }, { ...review, at: 1.5 }, { ...review, at: Infinity },
    { ...review, missing: "" }, { ...review, missing: false }, { ...review, extra: "ignored" }]) {
    assert.throws(() => store.saveReview(id, bad), TypeError);
  }
  for (const bad of [null, [], {}, { ...retry, workerId: "a b" }, { ...retry, goal: " " }, { ...retry, extra: 1 }]) {
    assert.throws(() => store.saveReview(id, { ...review, retry: bad }), TypeError);
    assert.throws(() => store.saveReport(id, { ...report, retry: bad }), TypeError);
  }
  assert.throws(() => store.enqueueRetry(id, "", "goal"), TypeError);
  assert.throws(() => store.enqueueRetry(id, "worker", ""), TypeError);
  assert.deepEqual(store.list(), [before]);
  const cancelled = store.enqueue("cancel");
  store.finish(cancelled.id, "cancelled", "cancelled");
  for (const parent of [cancelled.id, "missing"]) {
    assert.throws(() => store.enqueueRetry(parent, retry.workerId, retry.goal), /eligible/);
  }
  assert.equal(store.list().length, 2);
});
