import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin, localLookup } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobStoreKey, memoryStoreKey, runtimeProviderKey, traceStoreKey } from "@pasa/types";
import { memoryFiles, snapshot } from "../packages/cli/dist/host.js";
import { paJobs, plugin, profile, userMessage } from "./fixtures.mjs";

async function setup(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-admin-"));
  const blocked = Promise.withResolvers(), delivered = Promise.withResolvers(), side = Promise.withResolvers();
  const sideStarted = Promise.withResolvers();
  const turns = [], failures = [], replies = [];
  let seq = 0;
  function open(id) {
    return {
      id,
      async *send(turn, signal) {
        turns.push(turn.text);
        const request = userMessage(turn.text);
        if (request === "start side task") {
          yield paJobs([{ id: 1, goal: "SIDE" }]);
        } else if (turn.text === "SIDE") {
          sideStarted.resolve();
          await side.promise;
          yield { type: "completed", finalAnswer: "done" };
        } else if (request === "assign both") {
          yield paJobs([{ id: 1, goal: "first" }, { id: 2, goal: "second", workerId: "beta" }]);
        } else if (request === "assign failure") {
          yield paJobs([{ id: 3, goal: "FAIL" }]);
        } else if (request === "WAIT") {
          blocked.resolve();
          await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
          // Even a delayed successful result must not dispatch work after an interrupt.
          yield { type: "completed", structuredReply: {
            version: 2, text: "late", jobs: [{ key: "late", goal: "stale" }],
          } };
        } else if (request === "LOOKUP") {
          yield { type: "completed", structuredReply: {
            version: 2, text: "checking", shadow: { key: "check1", question: "check J1" },
          } };
        } else if (turn.trace?.actor === "worker" && turn.text.endsWith("\n当前任务：FAIL")) {
          throw new Error("synthetic-private-runtime-error");
        } else yield { type: "completed", finalAnswer: "done" };
      },
      async close() {},
    };
  }
  const runtime = plugin("controlled", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "controlled", resumeScope: "test:runtime",
        detect: async () => ({ interrupt: true, resume: true }),
        open: async () => open("session-" + ++seq),
        resume: async id => open(id),
      });
    },
  });
  const kernel = new Kernel([corePlugin, assistantPlugin, workersPlugin, sqliteStorePlugin, runtime]);
  t.after(async () => {
    side.resolve();
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const workers = ["alpha", "beta"].map(id =>
    ({ id, name: id, runtime: "inherit", cwd: "", timeoutMs: 0, instructions: "" }));
  async function start() {
    await kernel.start(profile("controlled", "core", "assistant",
      { id: "executor-workers", config: { workers, defaultWorker: "alpha" } },
      { id: "store-sqlite", config: { path: join(dir, "test.sqlite") } }));
    const pa = kernel.get(assistantKey);
    pa.start({
      send: job => { delivered.resolve(job); },
      onError: error => { failures.push(error); },
      followUp: (check, reply) => { replies.push({ check, reply }); },
      ...overrides,
    });
    return {
      pa, memory: kernel.get(memoryStoreKey), files: memoryFiles(kernel), jobs: kernel.get(jobStoreKey),
      trace: kernel.get(traceStoreKey), state: () => snapshot(kernel, []),
    };
  }
  return { kernel, start, blocked, delivered, side, sideStarted, turns, failures, replies };
}

const idle = { sessionId: null, runtimeSessionId: null, startedAt: null, queued: 0, canInterrupt: false };

test("interrupt aborts only the active PA turn, preserves queued messages and never dispatches stale output", async t => {
  const app = await setup(t);
  const { pa, state, jobs, trace } = await app.start();
  assert.deepEqual(state().session, idle);
  assert.throws(() => pa.interrupt(), /没有可中断/);
  assert.equal((await pa.chat("start side task")).jobs[0].id, "j1");
  const first = pa.chat("WAIT");
  await app.blocked.promise;
  const next = pa.chat("NEXT");
  const active = state().session;
  assert.ok(active.sessionId && active.startedAt);
  assert.equal(active.runtimeSessionId, "session-1");
  assert.equal(active.canInterrupt, true);
  assert.equal(active.queued, 1);
  assert.throws(() => pa.newConversation(), /中断/);
  await app.sideStarted.promise;
  assert.equal(jobs.get("j1").status, "running");
  app.side.resolve();
  assert.equal((await app.delivered.promise).status, "succeeded");
  const rejected = assert.rejects(first, { name: "AbortError", message: "已中断当前对话" });
  pa.interrupt();
  assert.throws(() => pa.interrupt(), /没有可中断/);
  await rejected;
  assert.equal((await next).text, "done");
  await pa.idle();
  assert.deepEqual(jobs.list().map(job => job.goal), ["SIDE"]);
  assert.deepEqual(trace.list({ openOnly: true }), []);
  assert.ok(trace.list().some(e => e.phase === "interrupted" && e.operation === "runtime.turn" && e.actor === "pa"));
  const ended = { ...idle, sessionId: active.sessionId, runtimeSessionId: "session-1" };
  assert.deepEqual(pa.status(), ended);
  await app.kernel.stop();
  const restarted = await app.start();
  assert.deepEqual(restarted.pa.status(), ended);
  restarted.pa.newConversation();
  assert.deepEqual(restarted.pa.status(), idle);
});

test("virtual documents have independent, restorable histories, revision checks and per-actor limits", async t => {
  const app = await setup(t);
  const { files, memory } = await app.start();
  assert.deepEqual(files.list().scopes, ["pa", "shadow", "worker:alpha", "worker:beta"]);
  const spec = { scope: "pa", path: "notes/MEMORY.md" };
  memory.set("other", "legacy");
  const initial = files.save({ ...spec, baseRevision: 0, content: "original" });
  assert.equal(initial.files[0].revision, 1);
  files.save({ ...spec, baseRevision: 1, content: "edited" });
  assert.throws(() => files.save({ ...spec, baseRevision: 1, content: "stale" }), /已变更/);
  files.save({ ...spec, scope: "worker:beta", content: "different" });
  for (const bad of [
    { path: "/tmp/file" }, { path: "../outside" }, { path: "nested/../outside" }, { path: "C:\\foo" },
    { path: "a".repeat(121) }, { scope: "worker:no-such-worker" }, { scope: "x" },
    { content: "a".repeat(4001) }, { restoreRevision: 1 },
  ]) assert.throws(() => files.save({ ...spec, content: "bad", ...bad }), TypeError);
  assert.throws(() => files.save({ ...spec, restoreRevision: 77 }), TypeError);
  const restored = files.save({ ...spec, restoreRevision: 1, baseRevision: 2 });
  const first = restored.files[0];
  assert.equal(first.content, "original");
  assert.equal(first.revision, 3);
  assert.equal(first.restoredFrom, 1);
  assert.deepEqual(first.history.map(item => item.revision), [2, 1]);
  assert.equal(restored.files[1].content, "different");
  await app.kernel.stop();
  const reopened = await app.start();
  assert.deepEqual(reopened.files.list(), restored);
  assert.equal(reopened.memory.list()[0].value, "legacy");
  const full = { scope: "shadow", content: "x".repeat(4000) };
  for (const path of ["a.md", "b.md", "c.md"]) reopened.files.save({ ...full, path });
  assert.throws(() => reopened.files.save({ ...full, content: "x", path: "d.md" }), /12000/);
  reopened.files.save({ ...full, path: "a.md", content: "" });
  reopened.files.save({ ...full, path: "d.md" });
  assert.throws(() => reopened.files.save({ scope: "shadow", path: "a.md", restoreRevision: 1 }), /12000/);
});

test("PA, Shadow lookup, follow-up PA and named Workers receive only their current documents", async t => {
  let shadow;
  const app = await setup(t, {
    async lookup(question, signal, files) {
      shadow = files;
      return [{ source: "j1", at: 1234, excerpt: "test fact" }];
    },
  });
  const { files, pa, state, jobs, memory, trace } = await app.start();
  const save = (scope, content) => files.save({ scope, path: "MEMORY.md", content });
  save("pa", "retired-file");
  save("pa", "pa-private");
  save("worker:alpha", "alpha-private");
  save("worker:beta", "beta-private");
  save("shadow", "shadow-private j1");
  assert.equal((await pa.chat("assign both")).jobs.length, 2);
  await pa.idle();
  assert.match(app.turns[1], /alpha-private/);
  assert.doesNotMatch(app.turns[1], /beta-private|pa-private|shadow-private/);
  assert.match(app.turns[2], /beta-private/);
  assert.doesNotMatch(app.turns[2], /alpha-private|pa-private|shadow-private/);
  assert.deepEqual(jobs.list().map(j => j.goal), ["first", "second"]);
  const { checkId } = await pa.chat("LOOKUP");
  await pa.idle();
  assert.equal(checkId, "r1");
  assert.deepEqual(shadow.map(file => file.content), ["shadow-private j1"]);
  const evidence = await localLookup(jobs, memory)("MEMORY.md", new AbortController().signal, shadow);
  assert.deepEqual(evidence.map(item => item.source), ["j1"]);
  assert.equal(app.turns.length, 5);
  assert.match(app.turns[0], /pa-private/);
  assert.doesNotMatch(app.turns[3], /pa-private/);
  for (const text of [app.turns[0], ...app.turns.slice(3)]) {
    assert.doesNotMatch(text, /alpha-private|beta-private|shadow-private|retired-file/);
  }
  assert.equal(state().checks[0].traceId, app.replies[0].check.traceId);
  assert.ok(state().checks[0].createdAt);
  save("pa", "");
  await pa.chat("NEW");
  assert.doesNotMatch(app.turns.at(-1), /pa-private/);
  assert.equal((await pa.chat("assign failure")).jobs[0].id, "j3");
  await pa.idle();
  assert.equal(jobs.list().at(-1).status, "failed");
  assert.doesNotMatch(JSON.stringify([trace.list(), state()]), /private|retired-file/);
  assert.deepEqual(app.failures, []);
});
