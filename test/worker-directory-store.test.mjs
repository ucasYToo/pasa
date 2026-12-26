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

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-worker-dir-"));
  const path = join(cwd, "jobs.sqlite");
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(cwd, { recursive: true, force: true });
  });
  const open = async () => {
    await kernel.start(profile({ id: "store-sqlite", config: { path } }));
    return kernel.get(jobStoreKey);
  };
  return { cwd, path, jobs: await open(), open, close: () => kernel.stop() };
}

const request = { key: "build", goal: "build", workerId: "developer" };

test("a Worker directory survives restart and is pinned to the resumed session", async t => {
  const { cwd, jobs, open, close } = await setup(t);
  const [first] = jobs.enqueueBatch([{ ...request, cwd }]);
  jobs.claim(first.id);
  jobs.bindSession(first.id, "session-1", "scope-1");
  jobs.finish(first.id, "succeeded", "built");
  await close();
  const resumed = await open();
  assert.equal(resumed.pendingDeliveries()[0].cwd, cwd);
  const next = { key: "test", goal: "test", continueFrom: first.id };
  assert.throws(() => resumed.enqueueBatch([{ ...next, cwd: join(cwd, "other") }]), /Cannot continue/);
  const [child] = resumed.enqueueBatch([next]);
  assert.equal(child.cwd, cwd);
  assert.equal(child.sessionId, "session-1");
  assert.deepEqual(resumed.enqueueBatch([{ ...next, cwd }]), [child]);
});

test("directory conflicts and invalid paths roll back the entire submission", async t => {
  const { cwd, jobs } = await setup(t);
  const [first] = jobs.enqueueBatch([{ ...request, cwd }]);
  assert.deepEqual(jobs.enqueueBatch([{ ...request, cwd }]), [first]);
  for (const replay of [request, { ...request, cwd: join(cwd, "other") }]) {
    assert.throws(() => jobs.enqueueBatch([{ ...request, key: "other" }, replay]), /Idempotency/);
  }
  for (const invalid of ["", "relative", cwd + "\0"]) {
    assert.throws(() => jobs.enqueueBatch([{ ...request, key: "bad", cwd: invalid }]), /Invalid Worker directory/);
  }
  assert.deepEqual(jobs.list(), [first]);
});

test("an automatic retry keeps the directory only on the original Worker", async t => {
  const { cwd, jobs } = await setup(t);
  for (const worker of ["developer", "reviewer"]) {
    const [parent] = jobs.enqueueBatch([{ ...request, key: worker, cwd }]);
    jobs.claim(parent.id);
    jobs.finish(parent.id, "failed", "try again");
    const child = jobs.enqueueRetry(parent.id, worker, "retry");
    assert.equal(child.cwd, worker === parent.workerId ? cwd : undefined);
    assert.equal(child.retryOf, parent.id);
    assert.deepEqual(jobs.get(child.id), child);
  }
});

test("a web search result follow-up cannot request or inherit a directory", async t => {
  const { cwd, jobs } = await setup(t);
  const [web, local] = jobs.enqueueBatch([
    { ...request, workerId: "search" }, { ...request, key: "local", cwd },
  ]);
  for (const job of [web, local]) {
    jobs.claim(job.id);
    jobs.finish(job.id, "succeeded", "found");
  }
  const follow = { key: "more", goal: "more", workerId: "search", continueFrom: web.id, followUp: true };
  assert.throws(() => jobs.enqueueBatch([{ ...follow, cwd }]), /Cannot continue/);
  assert.throws(() => jobs.enqueueBatch([{ ...follow, workerId: local.workerId, continueFrom: local.id }]), /Cannot continue/);
  assert.equal(jobs.enqueueBatch([follow])[0].cwd, undefined);
});

test("existing plans migrate without inventing a directory or losing the runtime", async t => {
  const { cwd, path, jobs, open, close } = await setup(t);
  const [first] = jobs.enqueueBatch([{ ...request, runtimeOverride: "claude", etaMinutes: 2 }]);
  jobs.claim(first.id);
  jobs.bindSession(first.id, "legacy", "scope");
  jobs.finish(first.id, "succeeded", "built");
  const before = jobs.list();
  await close();
  const db = new DatabaseSync(path);
  try { db.exec("ALTER TABLE job_plans DROP COLUMN cwd"); } finally { db.close(); }
  const migrated = await open();
  assert.deepEqual(migrated.list(), before);
  const next = { key: "test", goal: "test", continueFrom: first.id };
  assert.throws(() => migrated.enqueueBatch([{ ...next, cwd }]), /Cannot continue/);
  const [child] = migrated.enqueueBatch([next]);
  assert.equal(child.runtimeOverride, "claude");
  assert.equal("cwd" in child, false);
});
