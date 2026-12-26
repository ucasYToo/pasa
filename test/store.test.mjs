import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { conversationStoreKey, jobStoreKey, memoryStoreKey, traceStoreKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

async function database(t) {
  const directory = await mkdtemp(join(tmpdir(), "pasa-store-"));
  const path = join(directory, "local", "state.sqlite");
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(directory, { recursive: true });
  });
  const config = profile({ id: "store-sqlite", config: { path } });
  await kernel.start(config);
  return { kernel, config, path };
}

test("job IDs and idempotency survive restart, while delivery is acknowledged separately", async (t) => {
  const { kernel, config } = await database(t);
  const jobs = kernel.get(jobStoreKey);
  const job = jobs.enqueue("quote ' and \n中文", "once");
  assert.deepEqual(jobs.enqueue(job.goal, "once"), job);
  assert.throws(() => jobs.enqueue("different", "once"), /different goal/);
  const another = jobs.enqueue(job.goal);
  assert.notEqual(another.id, job.id);
  assert.notEqual(another.traceId, job.traceId);
  assert.deepEqual(jobs.list(), [job, another]);

  jobs.acknowledge(job.id);
  assert.equal(jobs.claim(job.id), true);
  assert.equal(jobs.claim(job.id), false);
  assert.equal(jobs.finish(job.id, "succeeded", "result"), true);
  assert.equal(jobs.finish(job.id, "failed", "late"), false);
  assert.equal(jobs.requeue(job.id), false);
  const completed = jobs.get(job.id);
  assert.equal(completed.output, "result");
  await kernel.stop();
  await kernel.start(config);
  const reopened = kernel.get(jobStoreKey);
  assert.deepEqual(reopened.pendingDeliveries(), [completed]);
  assert.deepEqual(reopened.enqueue(job.goal, "once"), completed);
  reopened.acknowledge(job.id);
  const receipt = reopened.get(job.id);
  assert.ok(receipt.deliveredAt);
  reopened.acknowledge(job.id);
  assert.deepEqual(reopened.get(job.id), receipt);
  await kernel.stop();
  await kernel.start(config);
  assert.deepEqual(kernel.get(jobStoreKey).pendingDeliveries(), []);
  assert.deepEqual(kernel.get(jobStoreKey).list(), [receipt, another]);
});

test("a conflicting job rolls back all previous inserts in its batch", async (t) => {
  const { kernel } = await database(t);
  const jobs = kernel.get(jobStoreKey);
  const existing = jobs.enqueue("previous", "taken");
  const first = { goal: "first", key: "new" };
  assert.throws(() => jobs.enqueueBatch([first, { goal: "second", key: "taken" }]), /different goal/);
  assert.deepEqual(jobs.list(), [existing]);
  assert.throws(() => jobs.enqueueBatch([first, { goal: "second", key: "new" }]), /different goal/);
  assert.deepEqual(jobs.list(), [existing]);
  const [created] = jobs.enqueueBatch([first]);
  assert.deepEqual(jobs.list(), [existing, created]);
});

test("a mixed batch keeps completed jobs and links only new ones to the dispatch trace", async (t) => {
  const { kernel, config } = await database(t);
  const jobs = kernel.get(jobStoreKey);
  const existing = jobs.enqueue("previous", "taken");
  jobs.claim(existing.id);
  jobs.finish(existing.id, "succeeded", "done");
  const completed = jobs.get(existing.id);
  const requests = [
    { goal: "first", key: "first" },
    { goal: "previous", key: "taken" },
    { goal: "last", key: "last" },
  ];
  const result = jobs.enqueueBatch(requests, "pa-trace");
  assert.deepEqual(result.map((job) => job.key), ["first", "taken", "last"]);
  assert.deepEqual(result.map((job) => job.traceId), ["pa-trace", existing.traceId, "pa-trace"]);
  assert.deepEqual(result[1], completed);
  await kernel.stop();
  await kernel.start(config);
  const reopened = kernel.get(jobStoreKey);
  assert.deepEqual(reopened.enqueueBatch(requests, "replay"), result);
  assert.deepEqual(reopened.list(), [completed, result[0], result[2]]);
});

test("older SQLite jobs receive stable trace IDs without changing completed work", async (t) => {
  const { kernel, config, path } = await database(t);
  const jobs = kernel.get(jobStoreKey);
  const job = jobs.enqueue("tracked", "key");
  jobs.claim(job.id);
  jobs.finish(job.id, "succeeded", "done");
  const other = jobs.enqueue("another");
  const previous = jobs.get(job.id);
  await kernel.stop();

  const old = new DatabaseSync(path);
  old.exec("ALTER TABLE jobs DROP COLUMN traceId");
  old.close();
  await kernel.start(config);
  const migrated = kernel.get(jobStoreKey);
  const updated = migrated.enqueue(job.goal, job.key);
  assert.ok(updated.traceId);
  assert.notEqual(updated.traceId, migrated.get(other.id).traceId);
  assert.deepEqual(updated, { ...previous, traceId: updated.traceId });
  await kernel.stop();
  await kernel.start(config);
  assert.deepEqual(kernel.get(jobStoreKey).get(job.id), updated);
});

test("trace events keep ordered cursors, filter by context and persist only declared fields", async (t) => {
  const { kernel, config, path } = await database(t);
  const traces = kernel.get(traceStoreKey);
  const input = {
    traceId: "trace", spanId: "span", parentSpanId: null, causationId: null,
    sessionId: "session", jobId: "j1", actor: "worker", plugin: "local", runtime: "fake",
    operation: "job.execute", phase: "started", durationMs: null,
  };
  const privateText = "not-for-the-trace-db";
  const first = traces.append({ ...input, prompt: privateText, id: "ignored", sequence: 99 });
  assert.deepEqual(first, { ...input, id: first.id, sequence: 1, occurredAt: first.occurredAt, schemaVersion: 1 });
  assert.match(first.id, /^[0-9a-f-]{36}$/);
  assert.ok(first.occurredAt > 0);
  const another = traces.append({ ...input, sessionId: null, jobId: null, traceId: "other", runtime: null });
  await kernel.stop();
  assert.equal((await readFile(path)).includes(privateText), false);

  await kernel.start(config);
  const reopened = kernel.get(traceStoreKey);
  const last = reopened.append({ ...input, phase: "completed", durationMs: 1.25, causationId: first.id });
  assert.ok(last.sequence > another.sequence);
  assert.deepEqual(reopened.list(), [first, another, last]);
  for (const filter of [{ traceId: "trace" }, { jobId: "j1" }, { sessionId: "session" }, { runtime: "fake" }]) {
    assert.deepEqual(reopened.list(filter), [first, last]);
    assert.deepEqual(reopened.list({ ...filter, after: first.sequence }), [last]);
  }
  assert.deepEqual(reopened.list({ jobId: "j1", traceId: "other" }), []);
  assert.deepEqual(reopened.list({ after: last.sequence }), []);
});

test("exclusive ownership protects a running worker and releases on close", async (t) => {
  const { kernel, config } = await database(t);
  const jobs = kernel.get(jobStoreKey);
  const { id } = jobs.enqueue("resume this task");
  assert.throws(() => jobs.bindSession(id, "abc", "home"), /not running/);
  assert.ok(jobs.claim(id));
  jobs.bindSession(id, "abc", "home");
  const contender = new Kernel([sqliteStorePlugin]);
  t.after(() => contender.stop());
  await assert.rejects(contender.start(config), (error) => /locked/.test(error.cause.message));
  assert.equal(jobs.get(id).status, "running");
  await kernel.stop();

  await contender.start(config);
  const recovered = contender.get(jobStoreKey);
  recovered.recover();
  recovered.recover();
  assert.equal(recovered.get(id).status, "interrupted");
  assert.deepEqual(recovered.pendingDeliveries(), []);
  assert.equal(recovered.claim(id), false);
  assert.equal(recovered.requeue(id), true);
  assert.equal(recovered.requeue(id), false);
  assert.equal(recovered.get(id).sessionId, "abc");
  assert.equal(recovered.get(id).sessionScope, "home");
  assert.equal(recovered.claim(id), true);
  assert.equal(recovered.finish(id, "failed", "reason"), true);
  assert.equal(recovered.pendingDeliveries()[0].output, "reason");
});

test("cancelled jobs cannot be claimed, recovered or overwritten by late completions", async (t) => {
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(() => kernel.stop());
  await kernel.start(profile({ id: "store-sqlite", config: { path: ":memory:" } }));
  const jobs = kernel.get(jobStoreKey);
  for (const state of ["queued", "running", "interrupted"]) {
    const { id } = jobs.enqueue(state);
    if (state !== "queued") jobs.claim(id);
    if (state === "interrupted") jobs.recover();
    assert.equal(jobs.finish(id, "cancelled", ""), true);
    jobs.recover();
    assert.equal(jobs.finish(id, "succeeded", "late"), false);
    assert.equal(jobs.requeue(id), false);
    assert.equal(jobs.claim(id), false);
    assert.equal(jobs.get(id).status, "cancelled");
  }
  assert.equal(jobs.pendingDeliveries().length, 3);
});

test("memory revisions, deletion and scoped conversation handles persist", async (t) => {
  const { kernel, config } = await database(t);
  const memory = kernel.get(memoryStoreKey);
  memory.set("tone", "neutral");
  memory.set("tone", "简洁");
  memory.set("temporary", "value");
  assert.ok(memory.forget("temporary"));
  assert.equal(memory.forget("temporary"), false);
  const conversations = kernel.get(conversationStoreKey);
  conversations.set("local", "old");
  conversations.set("local", "current");
  conversations.set("other", "separate");
  await kernel.stop();
  await kernel.start(config);
  const entries = kernel.get(memoryStoreKey).list();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].key, "tone");
  assert.equal(entries[0].value, "简洁");
  assert.ok(entries[0].updatedAt);
  const reopened = kernel.get(conversationStoreKey);
  assert.equal(reopened.get("local"), "current");
  assert.equal(reopened.get("other"), "separate");
  assert.equal(reopened.get("unknown"), undefined);
});
