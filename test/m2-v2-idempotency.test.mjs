import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sessionServiceKey } from "@pasa/core";
import { localExecutorPlugin } from "@pasa/executor-local";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobExecutorKey, jobStoreKey } from "@pasa/types";
import { parseReply } from "../packages/core/dist/reply.js";
import { plugin, profile } from "./fixtures.mjs";

function submissions(trace, jobs, version = 2) {
  return parseReply([{ type: "completed", structuredReply: { version, text: "收到。", jobs } }], trace).jobs;
}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-identity-"));
  const path = join(dir, "jobs.sqlite");
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const open = async () => {
    await kernel.start(profile({ id: "store-sqlite", config: { path } }));
    return kernel.get(jobStoreKey);
  };
  return { path, jobs: await open(), open, close: () => kernel.stop() };
}

test("V2 keys deduplicate a replay but allow another message, while V1 and manual keys stay global", async t => {
  const { jobs } = await setup(t);
  const submit = (trace, goal, version) => jobs.enqueueBatch(submissions(trace, [{ key: "read", goal }], version), trace)[0];
  assert.equal(jobs.latestId(), 0);
  const first = submit("a", "read one");
  assert.deepEqual(submit("a", "read one"), first);
  assert.throws(() => submit("a", "different"));
  assert.equal(submit("b", "read one").id, "j2");
  assert.equal(submit("c", "different").id, "j3");
  assert.deepEqual(submit("d", "original", 1), submit("e", "original", 1));
  assert.throws(() => submit("f", "different", 1));
  assert.deepEqual(jobs.enqueue("manual", "key", "g"), jobs.enqueue("manual", "key", "h"));
  assert.equal(jobs.latestId(), 5);
});

test("only trusted V2 finals can propose positive, consecutive task numbers", () => {
  const job = { id: 109, workerId: "reader", goal: "核对原报告", continueFrom: 108, etaMinutes: 2 };
  const text = "我来核对。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({ jobs: [job] }) + "\n<<<END_PASA_ACTIONS>>>";
  const reply = parseReply([{ type: "completed", finalAnswer: text }], "a");
  assert.deepEqual(reply.jobs, submissions("a", [job]));
  assert.equal(reply.jobs[0].id, "j109");
  assert.equal(reply.jobs[0].continueFrom, "j108");
  assert.equal(reply.jobs[0].etaMinutes, 2);
  assert.throws(() => parseReply([{ type: "text", text }, { type: "completed" }], "a"));
  assert.throws(() => submissions("a", [job], 1));
  for (const change of [{ id: "j109" }, { id: 0 }, { id: 1.2 }, { id: 2 ** 53 }, { key: "mixed" },
    { continueFrom: 109 }, { continueFrom: 0 }, { etaMinutes: -1 }, { etaMinutes: 3.5 }]) {
    assert.throws(() => submissions("a", [{ ...job, ...change }]));
  }
  assert.throws(() => submissions("a", [job, { ...job, id: 111 }]));
  assert.throws(() => submissions("a", [job, { key: "old", goal: "mixed" }]));
});

test("a failed batch rolls back IDs and plans, and a replay cannot allocate new IDs", async t => {
  const { jobs } = await setup(t);
  const tasks = [{ id: 1, goal: "first", etaMinutes: 2 }, { id: 2, goal: "second" }];
  const [a, b] = submissions("a", tasks);
  assert.throws(() => jobs.enqueueBatch([a, { ...b, id: "j3" }], "a"));
  assert.throws(() => jobs.enqueueBatch([a, { ...b, continueFrom: "j1" }], "a"));
  assert.equal(jobs.latestId(), 0);
  const batch = jobs.enqueueBatch([a, b], "a");
  assert.deepEqual(jobs.enqueueBatch([a, b], "a"), batch);
  assert.throws(() => jobs.enqueueBatch([a, b], "other"));
  assert.throws(() => jobs.enqueueBatch(submissions("other", tasks), "other"));
  assert.throws(() => jobs.enqueueBatch([{ ...a, id: "j3" }], "a"));
  assert.throws(() => jobs.enqueueBatch([{ ...a, etaMinutes: 1 }], "a"));
  assert.equal(jobs.enqueue("manual").id, "j3");
});

test("continuation preserves the original result and reuses only a completed matching Worker session", async t => {
  const db = await setup(t);
  const { jobs } = db;
  const first = jobs.enqueue("collect", "first", "a", "research");
  const follow = { id: 2, goal: "summarize", continueFrom: 1, etaMinutes: 3 };
  const submit = overrides => jobs.enqueueBatch(submissions("b", [{ ...follow, ...overrides }]), "b")[0];
  jobs.claim(first.id);
  jobs.bindSession(first.id, "session", "scope");
  assert.throws(() => submit());
  jobs.finish(first.id, "succeeded", "original result");
  jobs.acknowledge(first.id);
  const original = jobs.get(first.id);
  assert.throws(() => submit({ workerId: "other" }));
  const next = submit();
  assert.equal(next.id, "j2");
  assert.equal(next.status, "queued");
  assert.equal(next.workerId, "research");
  assert.equal(next.sessionId, "session");
  assert.equal(next.sessionScope, "scope");
  assert.equal(next.continueFrom, first.id);
  assert.equal(next.retryOf, undefined);
  assert.equal(next.etaMinutes, 3);
  assert.equal(next.output, null);
  assert.equal(next.traceId, "b");
  await db.close();
  const reopened = await db.open();
  assert.deepEqual(reopened.list(), [original, next]);
  const unavailable = reopened.enqueue("no session");
  reopened.claim(unavailable.id);
  reopened.finish(unavailable.id, "succeeded", "done");
  for (const continueFrom of [unavailable.id, "j999"]) {
    assert.throws(() => reopened.enqueueBatch([{ ...follow, id: "j4", key: "new", continueFrom }], "c"));
  }
  assert.equal(reopened.latestId(), 3);
});

test("quiet and retry decisions survive migration and restart, with one exact retry number", async t => {
  const db = await setup(t);
  const { id } = db.jobs.enqueue("lookup");
  db.jobs.claim(id);
  db.jobs.finish(id, "failed", "offline");
  await db.close();
  const sql = new DatabaseSync(db.path);
  sql.exec("ALTER TABLE job_reports DROP COLUMN quiet; DROP TABLE job_plans;");
  sql.close();
  const migrated = await db.open();
  const retry = { workerId: "lookup", goal: "public search", id: "j2" };
  const report = { outcome: "blocked", text: "waiting", quiet: true, retry };
  assert.throws(() => migrated.saveReport(id, { ...report, quiet: 1 }));
  assert.throws(() => migrated.saveReport(id, { ...report, retry: { ...retry, id: "j0" } }));
  migrated.saveReport(id, report);
  await db.close();
  const jobs = await db.open();
  assert.deepEqual(jobs.get(id).report, report);
  const enqueue = expected => jobs.enqueueRetry(id, retry.workerId, retry.goal, expected);
  assert.throws(() => enqueue("j3"));
  const child = enqueue(retry.id);
  assert.equal(child.id, "j2");
  assert.equal(child.retryOf, id);
  assert.equal(child.continueFrom, undefined);
  assert.deepEqual(enqueue(retry.id), child);
  assert.throws(() => enqueue("j3"));
  assert.equal(jobs.latestId(), 2);
});

for (const executor of [localExecutorPlugin, workersPlugin]) {
  test(executor.manifest.id + " sends the new goal to the original session without claiming interruption", async t => {
    const turns = [];
    const provider = plugin("test-sessions", {
      provides: { [sessionServiceKey]: "1.1.0" },
      setup(ctx) {
        ctx.provide(sessionServiceKey, {
          runtimeId: "test", resumeScope: "scope",
          async runTurn(text, _signal, options) {
            turns.push([text, options.resumeId]);
            options.onOpen("session");
            return [{ type: "completed", finalAnswer: "done" }];
          },
        });
      },
    });
    const kernel = new Kernel([provider, executor]);
    t.after(() => kernel.stop());
    const worker = { id: "one", name: "one", runtime: "inherit", cwd: "", instructions: "", timeoutMs: 0 };
    await kernel.start(profile("test-sessions", executor === workersPlugin
      ? { id: "executor-workers", config: { workers: [worker], defaultWorker: worker.id } }
      : "executor-local"));
    const service = kernel.get(jobExecutorKey);
    const signal = new AbortController().signal;
    let session;
    await service.execute({ goal: "first" }, signal, (sessionId, sessionScope) => { session = { sessionId, sessionScope }; });
    const follow = { ...session, continueFrom: "j1", goal: "next" };
    assert.throws(() => service.validateResume({ ...follow, sessionScope: "changed" }));
    await service.execute(follow, signal, () => {});
    assert.deepEqual(turns, [["first", undefined], ["next", "session"]]);
  });
}
