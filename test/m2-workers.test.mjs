import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { agentInstructions, assistantKey, assistantPlugin, corePlugin, sessionEvent } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobExecutorKey, jobStoreKey, runtimeProviderKey, traceStoreKey } from "@pasa/types";
import { paJobs, plugin, profile, userMessage } from "./fixtures.mjs";

const worker = (id, runtime, settings) => ({
  id, name: id, runtime, cwd: "", instructions: "", timeoutMs: 0, ...settings,
});
const inherited = worker("main", "inherit", { instructions: "collect references" });
const echo = worker("echo", "fake-echo");
const stream = worker("stream", "fake-stream");

async function app(t, decisions = {}) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "pasa-workers-"));
  const opened = [], events = [], deliveries = [], errors = [];
  const session = (id, options) => {
    const call = { id, options };
    opened.push(call);
    return {
      id,
      async *send(turn, signal) {
        call.text = turn.text;
        if (turn.text === "slow") await delay(1_000, null, { signal });
        const request = userMessage(turn.text);
        if (turn.trace.actor === "pa" && Object.hasOwn(decisions, request)) {
          yield paJobs(decisions[request]);
          return;
        }
        if (request === "delegate") {
          yield { type: "completed", structuredReply: {
            version: 2, text: "handed off", jobs: [{ key: "delegation", goal: "collect", workerId: "echo" }],
          } };
          return;
        }
        yield { type: "completed", finalAnswer: `main: ${turn.text}` };
      },
      async close() {},
    };
  };
  const runtime = plugin("pa-runtime", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.on(sessionEvent, item => { events.push(item); });
      ctx.provide(runtimeProviderKey, {
        id: "primary", resumeScope: "original",
        async detect() { return { interrupt: false, resume: true }; },
        async open(opts) { return session("primary-session", opts); },
        async resume(id, opts) { return session(id, opts); },
      });
    },
  });
  const kernel = new Kernel([runtime, corePlugin, workersPlugin, assistantPlugin, sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(cwd, { recursive: true, force: true });
  });
  async function start(workers, defaultWorker = workers[0].id) {
    await kernel.start(profile("pa-runtime", "core", "assistant",
      { id: "store-sqlite", config: { path: join(cwd, "test.sqlite") } },
      { id: "executor-workers", config: { workers, defaultWorker } }));
    const pa = kernel.get(assistantKey);
    pa.start({ send: job => { deliveries.push(job); }, onError: error => { errors.push(error); } });
    return { pa, jobs: kernel.get(jobStoreKey), executor: kernel.get(jobExecutorKey), trace: kernel.get(traceStoreKey) };
  }
  return { cwd, kernel, start, opened, events, errors, deliveries };
}

test("Worker config rejects invalid names, unknown routes, timer overflow and ambiguous defaults", () => {
  for (const changes of [
    { id: "a/b" }, { id: "." }, { id: ".." }, { name: " " }, { runtime: "toString" }, { runtime: "inherit", cwd: " " },
    { timeoutMs: -1 }, { timeoutMs: 1.5 }, { timeoutMs: 2 ** 31 }, { instructions: false }, { instructions: "x".repeat(16001) }, { instructions: "a\0b" }, { command: "x" },
  ]) {
    assert.throws(() => workersPlugin.prepare({ workers: [{ ...echo, ...changes }], defaultWorker: echo.id }));
  }
  assert.throws(() => workersPlugin.prepare({ workers: [echo, echo], defaultWorker: echo.id }));
  assert.throws(() => workersPlugin.prepare({ workers: [echo], defaultWorker: "absent" }));
});

test("dispatch uses the requested Worker, freezes the default, and forwards child events with the correct trace", async t => {
  const service = await app(t, {
    assign: [{ goal: "one", key: "one" }, { goal: "two", key: "two", workerId: stream.id },
      { goal: "three", key: "three", workerId: inherited.id }],
    conflict: [{ goal: "one", key: "one", workerId: stream.id }],
    unknown: [{ goal: "bad", key: "unavailable", workerId: "absent" }],
  });
  const { pa, jobs, executor, trace } = await service.start([inherited, echo, stream], echo.id);
  assert.equal(executor.defaultWorker, echo.id);
  assert.deepEqual(executor.workers.map(w => w.id), ["main", "echo", "stream"]);
  const [first, second, third] = (await pa.chat("assign", undefined, "assign-trace")).jobs;
  assert.match((await pa.chat("conflict", undefined, "assign-trace")).dispatchError, /失败/);
  assert.match((await pa.chat("unknown")).dispatchError, /失败/);
  await pa.idle();
  assert.deepEqual(service.errors, []);
  assert.deepEqual(jobs.list().map(j => [j.workerId, j.output]), [
    ["echo", "echo: one"], ["stream", "stream: TWO"], ["main", "main: three"],
  ]);
  const instructions = agentInstructions("worker", inherited.instructions);
  assert.equal(service.opened.filter(s => s.options.instructions === instructions).length, 1);
  for (const [job, runtime] of [[first, "fake-echo"], [second, "fake-stream"], [third, "primary"]]) {
    const turns = trace.list({ jobId: job.id }).filter(e => e.operation === "runtime.turn");
    assert.deepEqual(turns.map(t => t.runtime), [runtime, runtime]);
    const completed = service.events.filter(e => e.trace?.jobId === job.id && e.event.type === "completed");
    assert.equal(completed.length, 1);
    assert.equal(completed[0].trace.traceId, "assign-trace");
  }
});

test("PA receives the roster and can name a non-default Worker in the final reply", async t => {
  const { start, opened } = await app(t);
  const { jobs, pa } = await start([inherited, echo]);
  const response = await pa.chat("delegate");
  await pa.idle();
  assert.equal(response.text, "handed off");
  assert.match(opened[0].text, /本轮可用 Worker.*collect references/);
  const job = jobs.get(response.jobs[0].id);
  assert.equal(job.workerId, "echo");
  assert.equal(job.output, "echo: collect");
});

test("a Worker deadline fails only that job and both concurrent results are delivered once", async t => {
  const service = await app(t, {
    assign: [{ id: 1, goal: "slow" }, { id: 2, goal: "quick", workerId: echo.id }],
  });
  const { pa, jobs } = await service.start([{ ...inherited, timeoutMs: 15 }, echo]);
  const [slow, fast] = (await pa.chat("assign")).jobs;
  await pa.idle();
  assert.equal(jobs.get(slow.id).status, "failed");
  assert.match(jobs.get(slow.id).output, /timed out/);
  assert.equal(jobs.get(fast.id).status, "succeeded");
  assert.equal(jobs.get(fast.id).output, "echo: quick");
  assert.deepEqual(service.deliveries.map(j => j.id).sort(), [slow.id, fast.id]);
  assert.deepEqual(service.errors, []);
});

test("M1 jobs resume only on the matching inherited runtime and are rebound", async t => {
  const { start, kernel, opened } = await app(t);
  const { jobs } = await start([inherited]);
  const job = jobs.enqueue("old task");
  jobs.claim(job.id);
  jobs.bindSession(job.id, "old-session", "original");
  await kernel.stop();
  const wrong = await start([echo]);
  assert.throws(() => wrong.pa.resume(job.id), /original Worker/);
  assert.equal(wrong.jobs.get(job.id).status, "interrupted");
  await kernel.stop();
  const correct = await start([inherited]);
  correct.pa.resume(job.id);
  await correct.pa.idle();
  const result = correct.jobs.get(job.id);
  assert.equal(opened[0].id, "old-session");
  assert.equal(result.status, "succeeded");
  assert.notEqual(result.sessionScope, "original");
  assert.match(result.output, /old task/);
});

test("named Worker starts once in its own cwd and can resume after restart without changing route", async t => {
  const named = worker("reviewer", "claude");
  const service = await app(t, {
    assign: [{ id: 1, goal: "tool", workerId: named.id }, { id: 2, goal: "again", workerId: named.id }],
  });
  const { cwd, start, kernel } = service;
  const path = process.env.PATH;
  const fixture = new URL("./fixtures/m2-runtime.mjs", import.meta.url).href;
  const count = join(cwd, "boots.txt");
  await writeFile(join(cwd, "claude"), [
    "#!/usr/bin/env node",
    'if (process.argv.includes("--version")) require("node:fs").appendFileSync("boots.txt", "1");',
    `import(${JSON.stringify(fixture)});`,
  ].join("\n"), { mode: 0o700 });
  process.env.PATH = cwd + ":" + path;
  t.after(() => { process.env.PATH = path; });

  named.cwd = cwd;
  const { jobs, pa, trace } = await start([echo, named]);
  await assert.rejects(readFile(count), { code: "ENOENT" });
  const [first, another] = (await pa.chat("assign")).jobs;
  await pa.idle();
  assert.equal(jobs.get(another.id).output, "ok");
  assert.equal(await readFile(count, "utf8"), "1");
  const details = trace.list({ jobId: first.id, runtime: "claude" });
  assert.deepEqual(details.filter(e => e.operation === "tool").map(e => e.phase), ["started", "failed"]);
  assert.equal(details.find(e => e.operation === "model").usage.inputTokens, 7);
  const { sessionId, sessionScope } = jobs.get(first.id);
  const saved = jobs.enqueue("restore", "restart-key", undefined, named.id);
  jobs.claim(saved.id);
  jobs.bindSession(saved.id, sessionId, sessionScope);
  await kernel.stop();

  for (const altered of [echo, { ...named, cwd: "" }, { ...named, runtime: "codex" }]) {
    const wrong = await start([altered]);
    assert.throws(() => wrong.pa.resume(saved.id), /Worker/);
    assert.equal(wrong.jobs.get(saved.id).status, "interrupted");
    await kernel.stop();
  }
  const correct = await start([stream, named]);
  correct.pa.resume(saved.id);
  await correct.pa.idle();
  assert.equal(correct.jobs.get(saved.id).output, "continued");
  assert.equal(await readFile(count, "utf8"), "11");
  assert.deepEqual(service.errors, []);
});

test("Workspace writes require a named Codex Worker and cannot upgrade an existing session", async t => {
  const { cwd, start, kernel } = await app(t);
  const named = worker("builder", "codex", { cwd, workspaceWrite: true });
  for (const patch of [{ runtime: "inherit" }, { runtime: "claude" }, { runtime: "fake-echo" },
    { webSearch: true, cwd: "" }, { workspaceWrite: "yes" }]) {
    assert.throws(() => workersPlugin.prepare({ workers: [{ ...named, ...patch }], defaultWorker: named.id }));
  }
  const { executor } = await start([named]);
  assert.deepEqual(executor.workers[0].capabilities, ["workspace.write"]);
  const old = { workerId: named.id, cwd, status: "succeeded", sessionId: "test-session",
    sessionScope: JSON.stringify(["worker", named.id, "codex", cwd]) };
  const editable = { ...old, sessionScope: JSON.stringify(["worker", named.id, "codex", cwd, "workspace-write"]) };
  assert.equal(executor.canContinue(old), false);
  assert.equal(executor.canContinue(editable), true);
  await kernel.stop();
  const readonly = (await start([{ ...named, workspaceWrite: false }])).executor;
  assert.equal(readonly.canContinue(old), true);
  assert.equal(readonly.canContinue(editable), false);
});
