import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin, ShadowInbox } from "@pasa/core";
import { localExecutorPlugin } from "@pasa/executor-local";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobStoreKey, memoryStoreKey, runtimeProviderKey, traceStoreKey } from "@pasa/types";
import { plugin, profile, userMessage } from "./fixtures.mjs";

async function setup(t, reply) {
  const calls = [], delivered = [], announcements = [], errors = [];
  let id = 0;
  const runtime = plugin("script", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "script", detect: async () => ({ interrupt: true, resume: false }),
        async open() {
          return {
            id: "session-" + ++id, async close() {},
            async *send({ text, trace }, signal) {
              const actor = trace.actor;
              const input = text.startsWith("{") ? JSON.parse(text) : text;
              calls.push({ actor, input, trace });
              const answer = await reply(actor, input, signal);
              yield { type: "completed", finalAnswer: typeof answer === "string" ? answer : JSON.stringify(answer) };
            },
          };
        },
      });
    },
  });
  const kernel = new Kernel([runtime, corePlugin, assistantPlugin, sqliteStorePlugin, localExecutorPlugin]);
  t.after(async () => { await kernel.stop(); assert.deepEqual(errors, []); });
  await kernel.start(profile("script", "core", "executor-local",
    { id: "store-sqlite", config: { path: ":memory:" } },
    { id: "assistant", config: { shadowPrompt: "PRIVATE_INSTRUCTIONS" } }));
  const inbox = new ShadowInbox();
  const pa = kernel.get(assistantKey);
  pa.start({
    inbox, send(job) { delivered.push(job.report.text); }, onError(error) { errors.push(error); },
    announce(id, reply) { announcements.push(reply); },
    lookup: async () => [{ at: 5, source: "test", excerpt: "PRIVATE_EVIDENCE" }],
    followUp(check, reply) { delivered.push(reply.text); },
  });
  const files = kernel.get(memoryStoreKey).files;
  files.save({ scope: "shadow", path: "daily/NOTES.md", content: "PRIVATE_NOTE" });
  files.save({ scope: "pa", path: "facts.md", content: "PRIVATE_MEMORY" });
  return { pa, inbox, files, delivered, announcements, calls, rows: () => inbox.snapshot().shadowTurns,
    jobs: kernel.get(jobStoreKey), traces: kernel.get(traceStoreKey) };
}

test("Shadow chat shows accepted messages per real shadow span, including concurrent worker events and consultation", async t => {
  const { pa, inbox, rows, traces, calls, delivered } = await setup(t, (actor, input) => {
    if (actor === "worker") return "花园有三张桌子";
    if (actor === "shadow") {
      if (input.request) return { note: "需要核对场地", daily: "周六读书会" };
      if (input.snapshot) return "[quiet]";
      if (input.question) return "场地可用";
      if (input.workerResult) return { outcome: "done", text: "数量已核实" };
    }
    if (input.requestId) return "可以去花园";
    if (input.workerResult) return { outcome: "done", text: "有三张" };
    const action = userMessage(input) === "核实场地" ? { shadow: { key: "venue", question: "能用花园吗" } }
      : { jobs: [{ id: 1, goal: "清点桌子" }] };
    return "我看看。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(action) + "\n<<<END_PASA_ACTIONS>>>";
  });
  assert.deepEqual(rows(), []);
  inbox.receive("user", "command", "/remember name PRIVATE_COMMAND");
  inbox.receive("pa", "command", "PRIVATE_COMMAND");
  await pa.receive({ kind: "user", channel: "Web", sender: "小叶" }, "核实场地", "first");
  await pa.idle();
  await pa.receive({ kind: "schedule", name: "午间汇总", notification: "quiet" }, "盘点", "second");
  await pa.idle();
  const turns = rows();
  assert.deepEqual(turns.map(r => r.kind), ["observe", "consult", "observe", "start", "review"]);
  assert.match(turns[0].header, /来自小叶的Web消息/);
  assert.equal(turns[0].input, "核实场地");
  assert.equal(turns[0].output, "需要核对场地");
  assert.equal(turns[0].note, "周六读书会");
  assert.equal(turns[1].input, "能用花园吗");
  assert.equal(turns[1].output, "场地可用");
  assert.match(turns[2].header, /午间汇总.*静默/);
  assert.match(turns[3].input, /清点桌子/);
  assert.equal(turns[3].quiet, true);
  assert.equal(turns[4].input, "花园有三张桌子");
  assert.equal(turns[4].output, "数量已核实");
  assert.deepEqual(turns.slice(3).map(r => r.jobId), ["j1", "j1"]);
  assert.ok(turns.every(r => r.status === "completed" && r.finishedAt >= r.at));
  assert.deepEqual(turns.map(r => [r.traceId, r.spanId, r.at]), traces.list()
    .filter(e => e.operation === "runtime.turn" && e.actor === "shadow" && e.phase === "started")
    .map(e => [e.traceId, e.spanId, e.occurredAt]));
  assert.equal(delivered.length, 2);
  assert.equal(delivered[1], "有三张");
  assert.match(JSON.stringify(calls), /PRIVATE_EVIDENCE/);
  assert.match(JSON.stringify(calls), /PRIVATE_NOTE/);
  assert.doesNotMatch(JSON.stringify(turns), /PRIVATE_|PASA_ACTIONS|workerResult|snapshot/);
  assert.doesNotMatch(JSON.stringify(traces.list()), /花园|场地|桌子|读书会/);
  pa.newConversation();
  assert.deepEqual(rows(), turns);
});

test("Shadow chat preserves running, important and silent heartbeats without injecting its display into PA", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { pa, inbox, rows, files, announcements, jobs } = await setup(t, async (actor, input) => {
    if (actor === "pa") return "记得带伞";
    if (input.prompt === "巡查") {
      started.resolve();
      await release.promise;
      return "[!important] 要下雨\n[note] 改到室内";
    }
    return "[quiet]";
  });
  const task = pa.heartbeat("天气提醒", "巡查", { data: "PRIVATE_SNAPSHOT" }, "rain");
  await started.promise;
  const snapshot = rows();
  release.resolve();
  await task;
  await pa.heartbeat("日常", "检查在办", {}, "quiet");
  assert.equal(snapshot[0].status, "running");
  assert.equal(snapshot[0].output, undefined);
  assert.equal(rows()[0].kind, "heartbeat");
  assert.equal(rows()[0].header, "天气提醒");
  assert.equal(rows()[0].input, "巡查");
  assert.equal(rows()[0].important, true);
  assert.equal(rows()[0].output, "要下雨");
  assert.equal(rows()[0].note, "改到室内");
  assert.equal(rows()[1].quiet, true);
  assert.equal(rows()[1].output, undefined);
  assert.doesNotMatch(JSON.stringify(rows()), /PRIVATE_/);
  assert.equal(inbox.snapshot().shadowInbox.received, 0);
  assert.deepEqual(inbox.recent("quiet"), []);
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0].text, "记得带伞");
  assert.ok(files.current("shadow").some(f => f.content.includes("改到室内")));
  assert.deepEqual(jobs.list(), []);
});

test("Daily handoff retains only the title and real commit status, including across session reset", async t => {
  let valid = false;
  const { pa, rows } = await setup(t, (actor, input) => {
    if (input.includes("Pasa 日结 · PA")) return { facts: "PRIVATE_DRAFT", todos: "" };
    if (actor === "shadow") return valid
      ? { core: "", shadowCore: "PRIVATE_SHADOW", facts: "", todos: "", notes: "PRIVATE_DIARY", handoff: "PRIVATE_HANDOFF" } : "PRIVATE_BAD_REPLY";
    return "[quiet]就绪";
  });
  await assert.rejects(pa.rollover("bad"), /日结/);
  valid = true;
  await pa.rollover("ok");
  assert.deepEqual(rows().map(r => [r.kind, r.status]), [["daily", "failed"], ["daily", "completed"]]);
  assert.doesNotMatch(JSON.stringify(rows()), /PRIVATE_|notes|proposal|handoff/);
});

test("Invalid model output is never projected and aborted heartbeats have no invented reply", async t => {
  const opened = Promise.withResolvers();
  const stop = new AbortController();
  const { pa, rows } = await setup(t, async (actor, input, signal) => {
    if (actor === "pa") return "好";
    if (input.request) return { note: "PRIVATE_BAD", extra: "PRIVATE_BAD" };
    opened.resolve();
    await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  await pa.chat("你好", undefined, "hi");
  await pa.idle();
  const pending = pa.heartbeat("巡查", "看一下", {}, "stopped", stop.signal);
  await opened.promise;
  stop.abort();
  await assert.rejects(pending);
  assert.deepEqual(rows().map(r => r.status), ["failed", "interrupted"]);
  assert.ok(rows().every(r => r.output === undefined));
  assert.doesNotMatch(JSON.stringify(rows()), /PRIVATE_/);
});

test("The Shadow transcript has a per-host 300-turn limit and does not count as an inbox copy", () => {
  const inbox = new ShadowInbox();
  for (let i = 0; i <= 300; i++) {
    const turn = inbox.turn("observe", "示例", "问题 " + i);
    turn.open({ traceId: "trace", spanId: "s" + i, occurredAt: i });
    turn.complete("回答 " + i);
  }
  const { shadowTurns, shadowInbox } = inbox.snapshot();
  assert.equal(shadowTurns.length, 300);
  assert.equal(shadowTurns[0].spanId, "s1");
  assert.equal(shadowTurns.at(-1).output, "回答 300");
  assert.equal(shadowInbox.received, 0);
  assert.deepEqual(new ShadowInbox().snapshot().shadowTurns, []);
});

test("An echoed heartbeat packet does not put the activity snapshot into chat", async t => {
  const { pa, rows } = await setup(t, (actor, input) => "echo: " + JSON.stringify(input));
  await pa.heartbeat("回显", "只查当前活动", { private: "PRIVATE_SNAPSHOT" }, "echo");
  assert.equal(rows()[0].input, "只查当前活动");
  assert.equal(rows()[0].output, undefined);
  assert.doesNotMatch(JSON.stringify(rows()), /PRIVATE_|snapshot/);
});
