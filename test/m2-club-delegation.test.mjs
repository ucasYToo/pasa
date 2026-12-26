import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { conversationStoreKey, jobExecutorKey, jobStoreKey, runtimeProviderKey, traceStoreKey } from "@pasa/types";
import { delegation } from "../packages/core/dist/messages.js";
import { paJobs, plugin, profile, userMessage } from "./fixtures.mjs";

const member = id => ({ id, name: id, runtime: "inherit", instructions: "只读", timeoutMs: 0, cwd: "" });
const source = { kind: "user", channel: "Web", sender: "本机" };

async function setup(t, decide) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-club-route-"));
  const turns = [], errors = [], followUps = [];
  let seq = 0;
  // A local resumable stand-in. No harness processes or credentials.
  const session = id => ({
    id, async close() {},
    async *send(turn) {
      turns.push({ id, text: turn.text, actor: turn.trace.actor });
      if (turn.trace.actor === "worker") yield { type: "completed", finalAnswer: "完成 " + turn.text };
      else yield decide(userMessage(turn.text), turn);
    },
  });
  const runtime = decide ? plugin("script", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "fake-stream", resumeScope: "script:local",
        detect: async () => ({ resume: true, interrupt: false }),
        open: async () => session("s" + ++seq), resume: async id => session(id),
      });
    },
  }) : echoRuntimePlugin;
  const kernel = new Kernel([runtime, corePlugin, assistantPlugin, workersPlugin, sqliteStorePlugin]);
  const workers = [member("writer"), member("editor"), { ...member("web"), runtime: "codex", webSearch: true }];
  const config = profile(runtime.manifest.id, "core", "assistant",
    { id: "store-sqlite", config: { path: join(dir, "state.sqlite") } },
    { id: "executor-workers", config: { workers, defaultWorker: "writer" } });
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  async function start(lookup) {
    await kernel.start(config);
    const pa = kernel.get(assistantKey);
    pa.start({ send() {}, onError: error => errors.push(error), lookup,
      followUp(check, reply) { followUps.push({ check, reply }); } });
    return {
      pa, jobs: kernel.get(jobStoreKey), trace: kernel.get(traceStoreKey),
      workers: kernel.get(jobExecutorKey), routes: kernel.get(conversationStoreKey),
      send: (text, id) => pa.receive(source, text, id),
    };
  }
  return { turns, start, kernel, followUps };
}

test("delegation keeps old syntax and recognizes only explicit Worker routing options", () => {
  assert.equal(delegation("普通消息"), undefined);
  assert.equal(delegation("/job --key once 第一行\n第二行").text, "/job 第一行\n第二行");
  assert.equal(delegation("/job --worker writer --key key -- --new 示例").text, "/job --worker writer --new 示例");
  for (const runtime of ["codex", "claude", "deepseek", "fake-stream", "fake-echo", "local.custom"]) {
    const command = delegation("/job --worker editor --runtime " + runtime + " --continue j7 --key test 任务");
    assert.equal(command.text, "/job --worker editor 任务");
    assert.equal(command.route.runtimeOverride, runtime);
    assert.equal(command.route.continueFrom, "j7");
    assert.equal(command.route.key, "test");
  }
  for (const flags of ["--worker x --new --continue j1", "--worker x --runtime inherit", "--worker x --runtime /bin/tool",
    "--worker x --continue j0", "--worker x --continue 1", "--worker x --continue j1 --continue j2",
    "--worker x --new --new", "--worker x --runtime --new", "--runtime fake-echo", "--worker x --worker y"]) {
    assert.throws(() => delegation("/job " + flags + " 任务"), /用法/);
  }
});

test("a one-off choice reaches the real fake adapter after the receipt, without changing defaults or cloning a key", async t => {
  const { start } = await setup(t);
  const { send, pa, jobs, workers, trace } = await start();
  const original = workers.workers;
  const request = "/job --worker editor --runtime fake-stream --new --key demo hello";
  const result = await send(request, "first");
  assert.deepEqual(result.jobs, [{ id: "j1", status: "queued" }]);
  assert.equal(jobs.get("j1").status, "queued");
  assert.ok(!trace.list().some(e => e.operation === "job.execute"));
  await pa.idle();
  const first = jobs.get("j1");
  assert.equal(first.output, "stream: HELLO");
  assert.equal(first.workerId, "editor");
  assert.equal(first.runtimeOverride, "fake-stream");
  assert.deepEqual(workers.workers, original);
  const execution = trace.list({ jobId: "j1" }).filter(e => e.actor === "worker");
  assert.ok(execution.some(e => e.operation === "job.execute"));
  assert.ok(execution.every(e => e.runtime === "fake-stream"));
  assert.deepEqual((await send(request, "replay")).jobs, [{ id: "j1", status: "succeeded" }]);
  await assert.rejects(send(request.replace("fake-stream", "fake-echo"), "other"), /此键/);
  assert.ok((await send("/job --worker editor --continue j1 再做一次", "unavailable")).dispatchError);
  assert.ok((await send("/job --worker web --runtime fake-stream --new hello", "web")).dispatchError);
  // Recognizing an extensible runtime ID does not grant the built-in executor that capability.
  assert.ok((await send("/job --worker editor --runtime local.custom hello", "unknown")).dispatchError);
  await send("/job --worker editor hello", "default");
  await pa.idle();
  assert.deepEqual(jobs.list().map(j => j.output), ["stream: HELLO", "echo: hello"]);
});

test("only a matching PA decision can continue the selected Worker, while --new binds a separate session", async t => {
  const { start, turns } = await setup(t, (request, turn) => {
    if (request.endsWith("追问")) return { type: "completed", finalAnswer: "先确认范围好吗？" };
    const id = Number(/从 (\d+) 开始/.exec(turn.text)[1]);
    const goal = request.split(" ").at(-1);
    const plan = { id, goal };
    if (goal === "换成员") plan.workerId = "writer";
    if (goal === "误续接") plan.continueFrom = 1;
    if (goal === "私自切换") plan.runtimeOverride = "fake-echo";
    if (goal === "自动续接") plan.continueFrom = 2;
    return paJobs([plan]);
  });
  const { pa, send, jobs } = await start();
  const base = "/job --worker editor ";
  assert.equal((await send(base + "--new 追问", "question")).text, "先确认范围好吗？");
  assert.equal(jobs.list().length, 0);
  await send(base + "--runtime fake-stream --new 初稿", "a");
  await pa.idle();
  const first = jobs.get("j1");
  assert.equal(first.workerId, "editor");
  assert.ok(first.sessionId);
  const next = base + "--continue j1 --key next 修订";
  await send(next, "b");
  await pa.idle();
  const follow = jobs.get("j2");
  assert.equal(follow.continueFrom, first.id);
  assert.equal(follow.runtimeOverride, first.runtimeOverride);
  assert.equal(follow.sessionId, first.sessionId);
  assert.equal(follow.sessionScope, first.sessionScope);
  assert.deepEqual((await send(next, "again")).jobs, [{ id: "j2", status: "succeeded" }]);
  await assert.rejects(send(base + "--new --key next 修订", "conflict"), /此键/);
  const rejected = [
    "--continue j2 误续接", "--new 误续接", "--continue j1 换成员", "--new 私自切换",
    "--runtime fake-echo --continue j1 冲突", "--continue j999 失效",
  ];
  for (const flags of rejected) assert.ok((await send(base + flags, flags)).dispatchError, flags);
  assert.ok((await send("/job --worker writer --continue j1 失配", "worker")).dispatchError);
  assert.equal(jobs.list().length, 2);
  await send("自动续接", "automatic");
  await pa.idle();
  assert.equal(jobs.get("j3").runtimeOverride, first.runtimeOverride);
  assert.equal(jobs.get("j3").sessionId, first.sessionId);
  await send(base + "--new 新稿", "fresh");
  await pa.idle();
  assert.notEqual(jobs.get("j4").sessionId, first.sessionId);
  assert.equal(jobs.get("j4").runtimeOverride, undefined);
  await send(base + "--runtime fake-stream --continue j4 修改新稿", "same");
  await pa.idle();
  assert.equal(jobs.get("j5").sessionId, jobs.get("j4").sessionId);
  assert.equal(jobs.get("j5").runtimeOverride, undefined);
  assert.deepEqual(turns.filter(t => t.actor === "worker").map(t => t.text), ["初稿", "修订", "自动续接", "新稿", "修改新稿"]);
  assert.match(turns.find(t => t.actor === "pa" && userMessage(t.text) === "/job --worker editor 修订").text, /--continue j1/);
  assert.ok(!turns.some(t => t.text.includes("--key")));
});

test("an interrupted Shadow consultation restores the route and still requires a fresh PA decision", async t => {
  const app = await setup(t, (request, turn) => {
    if (turn.text.startsWith("{")) return paJobs([{ id: 1, goal: "汇总表格" }]);
    return { type: "completed", structuredReply: {
      version: 2, text: "我先核对一下。", shadow: { key: "check", question: "检查来源" },
    } };
  });
  const first = await app.start(async () => new Promise(() => {}));
  const command = "/job --worker editor --runtime fake-echo --new --key single 汇总表格";
  const answer = await first.send(command, "check");
  assert.equal(answer.checkId, "r1");
  assert.equal(first.jobs.list().length, 0);
  assert.doesNotMatch(first.routes.get("pending-job:check"), /汇总表格/);
  await app.kernel.stop();
  const next = await app.start(async () => [{ source: "示例", at: 1, excerpt: "资料齐备" }]);
  await next.pa.idle();
  const job = next.jobs.get("j1");
  assert.equal(job.workerId, "editor");
  assert.equal(job.key, "single");
  assert.equal(job.runtimeOverride, "fake-echo");
  assert.equal(job.output, "echo: 汇总表格");
  assert.equal(app.followUps.length, 1);
  assert.equal(next.routes.get("pending-job:check"), undefined);
  const after = app.turns.at(-1).text;
  assert.match(after, /--worker editor --runtime fake-echo --new/);
  assert.doesNotMatch(after, /single/);
});

test("pending consultations cannot be retargeted or survive cancellation as a fresh dispatch", async t => {
  const app = await setup(t, () => ({ type: "completed", structuredReply: {
    version: 2, text: "我先确认范围。", shadow: { key: "verify", question: "核对范围" },
  } }));
  const { pa, send, routes, jobs } = await app.start(async () => new Promise(() => {}));
  const request = "/job --worker editor --runtime fake-echo --new --key check 复查";
  const { checkId } = await send(request, "same");
  const previous = routes.get("pending-job:same");
  assert.ok(previous);
  assert.ok((await send(request.replace("editor", "writer"), "same")).dispatchError);
  assert.equal(routes.get("pending-job:same"), previous);
  pa.dismiss(checkId);
  await pa.idle();
  assert.equal(routes.get("pending-job:same"), undefined);
  assert.deepEqual(jobs.list(), []);
});
