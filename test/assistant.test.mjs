import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin, sessionEvent } from "@pasa/core";
import { localExecutorPlugin } from "@pasa/executor-local";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import {
  RuntimeUnavailableError, jobStoreKey, memoryStoreKey, runtimeProviderKey, traceStoreKey,
} from "@pasa/types";
import { paJobs, plugin, profile, userMessage } from "./fixtures.mjs";

async function setup(t, respond, config) {
  const directory = await mkdtemp(join(tmpdir(), "pasa-pa-"));
  const turns = [], workerTurns = [];
  const delivered = [];
  const errors = [];
  const emitted = [];
  let opened = 0;
  const session = (id) => ({
    id,
    async *send(turn, signal) {
      const worker = turn.trace.actor === "worker";
      (worker ? workerTurns : turns).push({ id, text: turn.text });
      const result = await respond(worker ? turn.text : userMessage(turn.text), signal);
      if (typeof result !== "string") {
        yield* result;
        return;
      }
      yield { type: "text", text: result };
      yield { type: "completed" };
    },
    async close() {},
  });
  const runtime = plugin("runtime", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.on(sessionEvent, (item) => { emitted.push(item); });
      ctx.provide(runtimeProviderKey, {
        resumeScope: "test",
        async detect() { return { resume: true, interrupt: false }; },
        async open() { return session(`s${++opened}`); },
        async resume(id) { return session(id); },
      });
    },
  });
  const kernel = new Kernel([assistantPlugin, runtime, sqliteStorePlugin, corePlugin, localExecutorPlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(directory, { recursive: true, force: true });
  });
  async function start(send = (job) => { delivered.push(job); }) {
    await kernel.start(profile({ id: "assistant", config }, "executor-local", "runtime", "core", {
      id: "store-sqlite", config: { path: join(directory, "test.sqlite") },
    }));
    const pa = kernel.get(assistantKey);
    pa.start({ send, onError: (error) => { errors.push(error); } });
    return { pa, jobs: kernel.get(jobStoreKey), memory: kernel.get(memoryStoreKey) };
  }
  return { start, kernel, turns, workerTurns, delivered, errors, emitted };
}

function block(jobs) {
  return ["收到。", "<<<PASA_ACTIONS_V1>>>", JSON.stringify({ jobs }), "<<<END_PASA_ACTIONS>>>"].join("\n");
}

const batch = [{ key: "alpha", goal: "first" }, { key: "beta", goal: "second" }];

test("a single trusted final answer atomically dispatches two jobs with one PA trace", async (t) => {
  const answer = block(batch);
  const worker = Promise.withResolvers();
  const app = await setup(t, (text) => {
    if (text === "first") return worker.promise;
    if (text === "second") return "ok";
    if (text.endsWith("hello")) return "hello back";
    return [
      { type: "text", text: answer.slice(0, 18) },
      { type: "text", text: answer.slice(18) },
      { type: "completed", finalAnswer: answer },
    ];
  });
  const { pa, jobs } = await app.start();
  const response = await pa.chat("delegate");
  assert.deepEqual(response, { text: "收到。", jobs: [{ id: "j1", status: "queued" }, { id: "j2", status: "queued" }] });
  assert.equal((await pa.chat("hello")).text, "hello back");
  assert.deepEqual(app.delivered, []);
  assert.doesNotMatch(JSON.stringify(app.emitted), /PASA_ACTIONS|alpha|beta/);
  worker.resolve("done");
  await pa.idle();
  assert.deepEqual(app.delivered.map((item) => item.id), ["j1", "j2"]);
  const [first, second] = jobs.list();
  assert.equal(first.traceId, second.traceId);
  const trace = app.kernel.get(traceStoreKey).list({ traceId: first.traceId });
  assert.ok(trace.some((event) => event.actor === "pa" && event.operation === "runtime.turn"));
  for (const job of [first, second]) {
    const dispatch = trace.find((event) => event.operation === "job.dispatch" && event.jobId === job.id);
    const execution = trace.find((event) => event.operation === "job.execute" && event.jobId === job.id);
    assert.equal(execution.parentSpanId, dispatch.spanId);
    assert.equal(dispatch.parentSpanId, trace[0].spanId);
    assert.equal(trace.find((event) => event.id === dispatch.causationId).operation, "runtime.turn");
  }
  const retried = await pa.chat("retry");
  await pa.idle();
  assert.deepEqual(retried.jobs.map((job) => job.status), ["succeeded", "succeeded"]);
  assert.equal(app.delivered.length, 2);
});

test("untrusted deltas, interrupted turns, quoted examples and malformed batches cannot dispatch", async (t) => {
  const valid = block(batch);
  const app = await setup(t, (text) => {
    if (text === "interrupted") return [{ type: "text", text: valid }, { type: "interrupted" }];
    if (text === "delta") return [{ type: "text", text: valid }, { type: "completed" }];
    return [{ type: "completed", finalAnswer: text }];
  });
  const { pa, jobs } = await app.start();
  await assert.rejects(pa.chat("interrupted"), /did not complete/);
  for (const text of ["```text\n" + valid + "\n```", "> " + valid.replaceAll("\n", "\n> "), "普通聊天"]) {
    assert.deepEqual(await pa.chat(text), { text, jobs: [] });
  }
  for (const text of [
    "delta", valid.slice(0, -2), valid + "\nextra", valid + "\n" + valid,
    block([...batch, { key: "extra", goal: "do it", permissions: ["write"] }]),
    block([batch[0], batch[0]]), block([{ goal: "missing key" }]),
  ]) {
    const reply = await pa.chat(text);
    assert.match(reply.dispatchError, /失败/);
    assert.doesNotMatch(JSON.stringify(reply), /PASA_ACTIONS|permissions|alpha/);
  }
  await pa.idle();
  assert.deepEqual(jobs.list(), []);
});

test("native structured replies obey dispatch permissions and roll back conflicting keys", async (t) => {
  const native = (jobs) => [{ type: "completed", structuredReply: { version: 1, text: "收到。", jobs } }];
  const disabled = await setup(t, () => native(batch), { allowModelDispatch: false });
  const locked = await disabled.start();
  assert.match((await locked.pa.chat("try")).dispatchError, /关闭/);
  assert.equal(locked.jobs.list().length, 0);

  const app = await setup(t, (text) => {
    if (text === "first") return "ok";
    if (text.endsWith("conflict")) return native([batch[1], { key: "alpha", goal: "changed" }]);
    return native([batch[0]]);
  });
  const { pa, jobs } = await app.start();
  assert.deepEqual((await pa.chat("dispatch")).jobs, [{ id: "j1", status: "queued" }]);
  await pa.idle();
  const conflict = await pa.chat("conflict");
  assert.deepEqual(conflict.jobs, []);
  assert.match(conflict.dispatchError, /失败/);
  assert.equal(jobs.list().length, 1);
});

test("PA returns a durable ID, chats on a different thread and delivers once", { timeout: 3000 }, async (t) => {
  const worker = Promise.withResolvers();
  const running = Promise.withResolvers();
  const app = await setup(t, (text) => {
    if (text === "delegate" || text === "change") {
      return [paJobs([{ key: "key", goal: text === "delegate" ? "work" : "other" }], 1)];
    }
    if (text !== "work") return "answer";
    running.resolve();
    return worker.promise;
  });
  const { pa, jobs, memory } = await app.start();
  memory.set("tone", "brief");
  const [job] = (await pa.chat("delegate")).jobs;
  assert.equal(jobs.get(job.id).goal, "work");
  assert.equal(job.status, "queued");
  await running.promise;
  assert.equal(jobs.get(job.id).status, "running");
  assert.deepEqual((await pa.chat("delegate")).jobs, [{ id: job.id, status: "running" }]);
  assert.match((await pa.chat("change")).dispatchError, /失败/);
  assert.equal(jobs.list().length, 1);
  assert.deepEqual(await pa.chat("question"), { text: "answer", jobs: [] });
  const foreground = app.turns.at(-1);
  assert.notEqual(app.workerTurns[0].id, foreground.id);
  assert.match(app.turns[0].text, /brief/);
  assert.doesNotMatch(foreground.text, /brief/);
  assert.match(foreground.text, /running|当前最新任务编号：1/);
  assert.deepEqual(app.delivered, []);
  worker.resolve("result");
  await pa.idle();
  assert.deepEqual(app.delivered.map(({ id, output }) => [id, output]), [[job.id, "result"]]);
  assert.ok(jobs.get(job.id).deliveredAt);
  await app.kernel.stop();

  const next = await app.start();
  assert.deepEqual((await next.pa.chat("delegate")).jobs, [{ id: job.id, status: "succeeded" }]);
  await next.pa.chat("next");
  assert.equal(app.turns.at(-1).id, foreground.id);
  assert.match(app.turns.at(-2).text, /brief/);
  assert.doesNotMatch(app.turns.at(-1).text, /brief/);
  next.memory.forget("tone");
  next.pa.newConversation();
  await next.pa.chat("again");
  assert.notEqual(app.turns.at(-1).id, foreground.id);
  assert.doesNotMatch(app.turns.at(-1).text, /brief/);
  await next.pa.idle();
  assert.equal(app.delivered.length, 1);
  assert.equal(app.workerTurns.length, 1);
  assert.equal(app.turns.length, 7);
  assert.deepEqual(app.errors, []);
});

test("failed delivery replays the persisted result after restart without repeating work", async (t) => {
  const app = await setup(t, text => text === "delegate" ? [paJobs([{ id: 1, goal: "work" }])] : "output");
  const { pa, jobs } = await app.start(async () => { throw new Error("offline"); });
  const [{ id }] = (await pa.chat("delegate")).jobs;
  await pa.idle();
  assert.match(app.errors[0].message, /offline/);
  assert.equal(jobs.get(id).status, "succeeded");
  assert.equal(jobs.get(id).deliveredAt, null);
  await app.kernel.stop();
  const next = await app.start();
  await next.pa.idle();
  assert.deepEqual(app.delivered.map((job) => job.output), ["output"]);
  assert.deepEqual(next.jobs.pendingDeliveries(), []);
  assert.equal(app.turns.length, 1);
  assert.equal(app.workerTurns.length, 1);
  const trace = app.kernel.get(traceStoreKey).list({ jobId: id });
  assert.deepEqual(trace.filter((event) => event.operation === "delivery").map((event) => event.phase),
    ["started", "failed", "started", "completed"]);
  assert.equal(trace.filter((e) => e.operation === "job.execute" && e.phase === "started").length, 1);
  assert.doesNotMatch(JSON.stringify(trace), /offline/);
});

test("runtime loss preserves the checkpoint and queued work until restart", async (t) => {
  const app = await setup(t, (text) => {
    if (text === "delegate") return [paJobs([{ id: 1, goal: "first" }, { id: 2, goal: "second" }])];
    if (text === "first") throw new RuntimeUnavailableError("disconnected");
    return "ok";
  });
  const { pa, jobs } = await app.start();
  const [first, second] = (await pa.chat("delegate", undefined, "trace-recover")).jobs;
  await pa.idle();
  assert.equal(jobs.get(first.id).status, "interrupted");
  assert.equal(jobs.get(second.id).status, "queued");
  assert.ok(app.errors[0] instanceof RuntimeUnavailableError);
  assert.deepEqual(app.delivered, []);
  await app.kernel.stop();
  const next = await app.start();
  await next.pa.idle();
  assert.equal(next.jobs.get(second.id).status, "succeeded");
  assert.equal(next.jobs.get(first.id).status, "interrupted");
  next.pa.resume(first.id);
  assert.throws(() => next.pa.resume(first.id), /Cannot resume/);
  await next.pa.idle();
  assert.equal(app.workerTurns[2].id, app.workerTurns[0].id);
  assert.match(app.workerTurns[2].text, /first/);
  assert.equal(next.jobs.get(first.id).status, "succeeded");
  assert.deepEqual(app.delivered.map((job) => job.id), [second.id, first.id]);
  const trace = app.kernel.get(traceStoreKey).list({ jobId: first.id });
  assert.ok(trace.every((event) => event.traceId === "trace-recover"));
  assert.deepEqual(trace.filter((event) => event.operation === "job.execute").map((event) => event.phase),
    ["started", "interrupted", "started", "completed"]);
});

test("cancellation wins over late results, and a failed task leaves the next one runnable", async (t) => {
  const running = Promise.withResolvers();
  const app = await setup(t, async (text, signal) => {
    if (text === "delegate") return [paJobs(["hold", "skip", "broken", "final"].map((goal, i) => ({ goal, id: i + 1 })))];
    if (text === "broken") throw new Error("worker error");
    if (text === "hold") {
      running.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    }
    return "ok";
  });
  const { pa, jobs } = await app.start();
  const [active, queued, failed, last] = (await pa.chat("delegate")).jobs;
  await running.promise;
  pa.cancel(queued.id);
  pa.cancel(active.id);
  await pa.idle();
  assert.equal(jobs.get(active.id).status, "cancelled");
  assert.equal(jobs.get(queued.id).status, "cancelled");
  assert.equal(jobs.get(failed.id).status, "failed");
  assert.equal(jobs.get(failed.id).output, "worker error");
  assert.equal(jobs.get(last.id).status, "succeeded");
  assert.deepEqual(app.workerTurns.map((turn) => turn.text), ["hold", "broken", "final"]);
  assert.equal(app.delivered.length, 4);
  assert.deepEqual(app.errors, []);
  const store = app.kernel.get(traceStoreKey);
  assert.ok(store.list({ jobId: active.id }).some((e) => e.phase === "cancelled"));
  assert.ok(store.list({ jobId: queued.id }).some((e) => e.operation === "job.cancel"));
  const failure = store.list({ jobId: failed.id });
  assert.ok(failure.some((e) => e.phase === "failed"));
  assert.doesNotMatch(JSON.stringify(failure), /worker error/);
  assert.deepEqual(store.list({ openOnly: true }), []);
});
