import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobStoreKey, memoryStoreKey, RuntimeUnavailableError, traceStoreKey } from "@pasa/types";
import { JobQueue } from "../packages/core/dist/queue.js";
import { ExecutionTrace } from "../packages/core/dist/trace.js";
import { profile } from "./fixtures.mjs";

// Only the executor is scripted. All claims, checkpoints, deliveries and traces use SQLite.
async function fixture(t, { onError, send, lateSuccess } = {}) {
  const kernel = new Kernel([sqliteStorePlugin]);
  await kernel.start(profile({ id: "store-sqlite", config: { path: ":memory:" } }));
  const jobs = kernel.get(jobStoreKey), traces = kernel.get(traceStoreKey);
  const trace = new ExecutionTrace(traces, "script", () => "main", () => {});
  const calls = [], deliveries = [], errors = [], gates = new Map();
  let queue;
  function gate(goal) {
    if (!gates.has(goal)) gates.set(goal, { started: Promise.withResolvers(), finish: Promise.withResolvers() });
    return gates.get(goal);
  }
  function start() {
    queue = new JobQueue(jobs, {
      concurrency: 3,
      async execute(job, signal, bindSession) {
        const current = gate(job.goal);
        gates.delete(job.goal);
        calls.push(job.goal);
        bindSession(job.sessionId ?? "session-" + job.id, job.sessionScope ?? "workspace", "script");
        signal.addEventListener("abort", () => {
          if (job.goal === lateSuccess) current.finish.resolve("late result");
          else current.finish.reject(signal.reason);
        }, { once: true });
        current.started.resolve(job);
        return current.finish.promise;
      },
    }, {
      async send(job) { await send?.(job); deliveries.push(job.goal); },
      onError(error) { errors.push(error); onError?.(error, queue); },
    }, trace, kernel.get(memoryStoreKey));
    return queue;
  }
  function accept(goal, parent) {
    const control = gate(goal);
    const [job] = jobs.enqueueBatch([{ key: goal, goal, workerId: "shared",
      ...(parent && { continueFrom: parent }) }], "trace-" + goal);
    const message = trace.message(undefined, job.traceId);
    queue.accept(job, message);
    trace.end(message);
    return { id: job.id, ...control };
  }
  t.after(async () => { await queue.stop(); await kernel.stop(); });
  return { queue: start(), start, jobs, traces, gate, accept, calls, deliveries, errors };
}

test("three independent jobs run together, a fourth waits and idle includes delivery", async t => {
  const release = Promise.withResolvers(), sending = Promise.withResolvers();
  const { queue, jobs, accept, calls, deliveries } = await fixture(t, {
    async send(job) {
      if (job.goal === "four") { sending.resolve(); await release.promise; }
    },
  });
  const a = accept("one"), b = accept("two"), c = accept("three"), d = accept("four");
  let idle = false;
  const drain = queue.idle().then(() => { idle = true; });
  try {
    await Promise.all([a.started.promise, b.started.promise, c.started.promise]);
    await tick();
    assert.deepEqual(calls, ["one", "two", "three"]);
    assert.equal(jobs.get(d.id).status, "queued");
    c.finish.resolve("done");
    await d.started.promise;
    assert.deepEqual(jobs.list().map(j => j.status), ["running", "running", "succeeded", "running"]);
    a.finish.resolve("done");
    b.finish.resolve("done");
    d.finish.resolve("done");
    await sending.promise;
    await tick();
    assert.equal(idle, false);
    assert.equal(jobs.get(d.id).deliveredAt, null);
  } finally { release.resolve(); }
  await drain;
  assert.deepEqual(deliveries.sort(), ["four", "one", "three", "two"]);
  assert.deepEqual(jobs.pendingDeliveries(), []);
});

test("continuations serialize only within the same scoped session and do not block unrelated jobs", async t => {
  const { jobs, queue, accept, calls, traces } = await fixture(t);
  function seed(scope) {
    const { id } = jobs.enqueue("parent", undefined, undefined, "shared");
    jobs.claim(id);
    jobs.bindSession(id, "same-session-id", scope);
    jobs.finish(id, "succeeded", "old");
    jobs.acknowledge(id);
    return id;
  }
  const left = seed("left"), right = seed("right");
  const a = accept("first", left), b = accept("second", left), c = accept("other", right), d = accept("fresh");
  await Promise.all([a.started.promise, c.started.promise, d.started.promise]);
  assert.deepEqual(calls, ["first", "other", "fresh"]);
  c.finish.resolve("ok");
  await tick();
  assert.equal(jobs.get(b.id).status, "queued");
  a.finish.resolve("ok");
  const next = await b.started.promise;
  assert.equal(next.sessionScope, "left");
  assert.equal(next.sessionId, "same-session-id");
  b.finish.resolve("ok");
  d.finish.resolve("ok");
  await queue.idle();
  assert.ok(jobs.list().every(j => j.status === "succeeded" && j.deliveredAt));
  assert.deepEqual(traces.list({ openOnly: true }), []);
});

test("disconnect, task failure and cancellation leave independent sessions runnable", async t => {
  const { queue, jobs, traces, accept, gate, calls, deliveries, errors } = await fixture(t);
  const lost = accept("lost"), failed = accept("failed"), cancelled = accept("cancelled");
  const kept = accept("kept"), skipped = accept("skipped");
  await Promise.all([lost.started.promise, failed.started.promise, cancelled.started.promise]);
  queue.cancel(skipped.id);
  queue.cancel(cancelled.id);
  lost.finish.reject(new RuntimeUnavailableError("disconnected"));
  failed.finish.reject(new Error("task failed"));
  await kept.started.promise;
  kept.finish.resolve("ok");
  await queue.idle();
  assert.deepEqual(jobs.list().map(j => j.status), ["interrupted", "failed", "cancelled", "succeeded", "cancelled"]);
  assert.ok(!calls.includes("skipped"));
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof RuntimeUnavailableError);
  assert.deepEqual(deliveries.sort(), ["cancelled", "failed", "kept", "skipped"]);
  const retry = gate("lost");
  queue.resume(lost.id);
  assert.equal((await retry.started.promise).sessionId, "session-" + lost.id);
  retry.finish.resolve("recovered");
  await queue.idle();
  assert.equal(jobs.get(lost.id).output, "recovered");
  assert.equal(deliveries.at(-1), "lost");
  assert.deepEqual(traces.list({ openOnly: true }), []);
});

test("stop interrupts active jobs, preserves queued work and leaves no side effects until restart", async t => {
  const { queue, jobs, traces, start, accept, calls, deliveries, errors } = await fixture(t);
  const active = ["a", "b", "c"].map(goal => accept(goal));
  const waiting = accept("d");
  await Promise.all(active.map(task => task.started.promise));
  await queue.stop();
  assert.deepEqual(jobs.list().map(j => j.status), ["interrupted", "interrupted", "interrupted", "queued"]);
  assert.deepEqual(calls, ["a", "b", "c"]);
  assert.deepEqual(deliveries, []);
  assert.deepEqual(traces.list({ openOnly: true }), []);
  assert.throws(() => queue.resume(active[0].id), RuntimeUnavailableError);
  const restarted = start();
  await waiting.started.promise;
  waiting.finish.resolve("ok");
  await restarted.idle();
  assert.deepEqual(deliveries, ["d"]);
  assert.equal(jobs.get(waiting.id).status, "succeeded");
  assert.deepEqual(errors, []);
});

test("an immediate resume from onError cannot lose the requeued job before the old run unwinds", async t => {
  const { queue, jobs, accept, gate, calls, deliveries, errors } = await fixture(t, {
    onError(_error, queue) { queue.resume("j1"); },
  });
  const first = accept("recover");
  await first.started.promise;
  const retry = gate("recover");
  retry.finish.resolve("ok");
  first.finish.reject(new RuntimeUnavailableError("lost"));
  await queue.idle();
  assert.equal(errors.length, 1);
  assert.deepEqual(calls, ["recover", "recover"]);
  assert.equal(jobs.get(first.id).status, "succeeded");
  assert.deepEqual(deliveries, ["recover"]);
});

test("a late executor success after stop is interrupted and never delivered on restart", async t => {
  const { queue, jobs, traces, start, accept, deliveries } = await fixture(t, { lateSuccess: "late" });
  const task = accept("late");
  await task.started.promise;
  await queue.stop();
  assert.equal(jobs.get(task.id).status, "interrupted");
  assert.equal(jobs.get(task.id).output, null);
  assert.deepEqual(jobs.pendingDeliveries(), []);
  const phases = traces.list({ jobId: task.id }).filter(e => e.operation === "job.execute").map(e => e.phase);
  assert.deepEqual(phases, ["started", "interrupted"]);
  await start().idle();
  assert.deepEqual(deliveries, []);
});
