import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobStoreKey, memoryStoreKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

async function database(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-mesh-store-"));
  const path = join(dir, "test.sqlite");
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const open = async () => {
    await kernel.start(profile({ id: "store-sqlite", config: { path } }));
    return kernel.get(jobStoreKey);
  };
  return { jobs: await open(), path, open, close: () => kernel.stop(), memory: () => kernel.get(memoryStoreKey) };
}

const source = { name: "Studio", nodeId: "a".repeat(32), requestId: "b".repeat(32), kind: "consult" };
const local = { key: "manual", goal: "Check the inventory", workerId: "audit" };
const request = { ...local, key: "remote", permission: "readOnly", externalSource: source };

test("the Worker’s Mesh note is editable, scoped and loaded only by its exact path", async t => {
  const { memory, close, open } = await database(t);
  const files = memory().files;
  const scope = "worker:audit", path = "notes/mesh.md";
  files.save({ scope, path, content: "Lot blue", baseRevision: 0 });
  files.save({ scope, path, content: "Lot green", baseRevision: 1 });
  files.save({ scope, path: "core.md", content: "Private notes" });
  files.save({ scope: "worker:other", path, content: "Other team" });
  assert.equal(files.list(scope).find(file => file.path === path).revision, 2);
  const diskFile = join(memory().roleDirectory(scope), "memory", path);
  assert.equal(await readFile(diskFile, "utf8"), "Lot green");
  await close();
  await open();
  const restored = memory().files;
  assert.equal(restored.get(scope, path).content, "Lot green");
  assert.equal(restored.get("worker:other", path).content, "Other team");
  assert.equal(restored.get("pa", path), undefined);
  assert.equal(restored.get("shadow", path), undefined);
  assert.deepEqual(restored.current(scope, "resident").map(file => file.path), ["core.md"]);
  await unlink(diskFile);
  await symlink("../core.md", diskFile);
  assert.throws(() => restored.get(scope, path), /ordinary file/);
});

test("Mesh enqueues, recovers and delivers the same bound job without keeping transient context", async t => {
  const { jobs, close, open, path } = await database(t);
  const [job] = jobs.enqueueBatch([{
    ...request, externalSource: { ...source, secret: "never-store" }, externalContext: "private retrieval data",
  }], "trace");
  assert.deepEqual(job.externalSource, source);
  assert.equal(job.permission, "readOnly");
  assert.ok(!("externalContext" in job));
  jobs.claim(job.id);
  jobs.bindSession(job.id, "session", "scope");
  await close();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT * FROM job_plans WHERE jobId = ?").get(job.id);
    assert.deepEqual(JSON.parse(row.externalSource), source);
    assert.doesNotMatch(JSON.stringify(row), /never-store|private retrieval data/);
  } finally { db.close(); }
  const resumed = await open();
  resumed.recover();
  assert.equal(resumed.get(job.id).status, "interrupted");
  assert.ok(resumed.requeue(job.id));
  assert.ok(resumed.claim(job.id));
  const running = resumed.get(job.id);
  assert.equal(running.permission, "readOnly");
  assert.equal(running.sessionId, "session");
  assert.deepEqual(running.externalSource, source);
  resumed.finish(job.id, "succeeded", "verified");
  const result = resumed.saveReport(job.id, { outcome: "done", text: "verified" });
  await close();
  const replay = await open();
  assert.deepEqual(replay.pendingDeliveries(), [result]);
  assert.deepEqual(replay.enqueueBatch([request], "trace"), [result]);
  replay.acknowledge(job.id);
  assert.deepEqual(replay.list()[0].externalSource, source);
});

test("Mesh source, permission and trace participate in idempotency and batch rollback", async t => {
  const { jobs } = await database(t);
  const first = jobs.enqueueBatch([request], "trace");
  const reversed = Object.fromEntries(Object.entries(source).reverse());
  assert.deepEqual(jobs.enqueueBatch([{ ...request, externalSource: reversed }], "trace"), first);
  for (const patch of [
    { permission: "full" }, { externalSource: undefined },
    ...[{ name: "Other" }, { nodeId: "c".repeat(32) }, { requestId: "d".repeat(32) }, { kind: "dispatch" }]
      .map(change => ({ externalSource: { ...source, ...change } })),
  ]) {
    assert.throws(() => jobs.enqueueBatch([local, { ...request, ...patch }], "trace"), /Idempotency/);
  }
  assert.throws(() => jobs.enqueueBatch([request], "other"), /Idempotency/);
  assert.throws(() => jobs.enqueue(request.goal, request.key, "trace", request.workerId), /Idempotency/);
  for (const patch of [
    { permission: undefined }, { permission: "admin" }, { externalSource: null },
    { externalSource: { ...source, kind: "user" } }, { externalSource: { ...source, requestId: "" } },
  ]) {
    assert.throws(() => jobs.enqueueBatch([local, { ...request, key: "bad", ...patch }]), /Invalid/);
  }
  assert.deepEqual(jobs.list(), first);
  assert.equal(jobs.latestId(), 1);
});

test("external requests cannot borrow a local session or become unbound continuations and retries", async t => {
  const { jobs } = await database(t);
  const [owner, remote, report] = jobs.enqueueBatch([local, request, {
    ...request, permission: "full", key: "write",
    externalSource: { ...source, kind: "dispatch", requestId: "e".repeat(32) },
  }]);
  for (const job of [owner, remote, report]) {
    jobs.claim(job.id);
    if (job !== report) jobs.bindSession(job.id, "session-" + job.id, "scope");
    jobs.finish(job.id, "succeeded", "verified");
  }
  for (const follow of [
    { ...request, continueFrom: owner.id }, { ...local, continueFrom: remote.id },
    { ...request, continueFrom: remote.id }, { ...local, continueFrom: report.id, followUp: true },
  ]) {
    assert.throws(() => jobs.enqueueBatch([{ ...follow, key: "follow" }]), /Cannot continue/);
  }
  for (const id of [remote.id, report.id]) assert.throws(() => jobs.enqueueRetry(id, "other", "replay"), /retry/);
  assert.equal(jobs.latestId(), 3);
});

test("legacy plans keep their shape and explicit local permissions survive retries and continuations", async t => {
  const { jobs, path, close, open } = await database(t);
  const legacy = jobs.enqueueBatch([{ ...local, etaMinutes: 2 }]);
  await close();
  const db = new DatabaseSync(path);
  try { db.exec("ALTER TABLE job_plans DROP COLUMN externalSource; ALTER TABLE job_plans DROP COLUMN permission"); }
  finally { db.close(); }
  const restored = await open();
  assert.deepEqual(restored.list(), legacy);
  const [first] = restored.enqueueBatch([{ ...local, key: "read", permission: "readOnly" }]);
  restored.claim(first.id);
  restored.bindSession(first.id, "owner", "local");
  restored.finish(first.id, "succeeded", "verified");
  const follow = { ...local, key: "next", continueFrom: first.id };
  assert.throws(() => restored.enqueueBatch([{ ...follow, permission: "full" }]), /Cannot continue/);
  assert.equal(restored.enqueueBatch([follow])[0].permission, "readOnly");
  assert.equal(restored.enqueueRetry(first.id, "reader", "lookup").permission, "readOnly");
});
