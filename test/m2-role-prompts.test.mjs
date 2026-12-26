import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assistantKey, assistantPlugin, corePlugin } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import {
  checkStoreKey, jobExecutorKey, jobStoreKey, memoryStoreKey, runtimeProviderKey, traceStoreKey,
} from "@pasa/types";
import { plugin, profile } from "./fixtures.mjs";

const prompts = { paPrompt: "PA-专用指令", shadowPrompt: "Shadow-专用指令" };
const question = "核对合成样本";
const evidence = [{ source: "j3", at: Date.UTC(2026, 0, 1), excerpt: "合成资料 23 份" }];
const block = data => "收到。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(data) + "\n<<<END_PASA_ACTIONS>>>";
const check = block({ shadow: { key: "verify", question } });
const jobs = [{ workerId: "audit", goal: "复查", key: "go" }];

// Only the session service knows this synthetic runtime. Distinguish open from resume.
async function fixture(t, respond, onOpen = () => {}) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-role-"));
  const turns = [], closed = [], replies = [], errors = [];
  let seq = 0;
  function open(options, resumeId) {
    onOpen(options);
    const id = resumeId ?? "session-" + ++seq;
    return {
      id,
      async *send(turn, signal) {
        const request = { id, resumeId, ...options, text: turn.text, actor: turn.trace.actor, signal };
        turns.push(request);
        if (request.actor === "shadow") {
          yield { type: "usage", usage: { inputTokens: 34, raw: "private-input" } };
          yield { type: "tool", phase: "started", id: "private-id", args: "private-args" };
        }
        const reply = await respond(request);
        yield typeof reply === "string" ? { type: "completed", finalAnswer: reply } : reply;
      },
      async close() { closed.push(id); },
    };
  }
  const spy = plugin("spy", {
    provides: { [runtimeProviderKey]: "1.0.0", [jobExecutorKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "spy", resumeScope: "spy:local", detect: async () => ({ interrupt: true, resume: true }),
        open: async options => open(options), resume: async (id, options) => open(options, id),
      });
      ctx.provide(jobExecutorKey, {
        workers: [{ id: "audit", name: "审计员", runtime: "inherit", instructions: "核对任务" }],
        defaultWorker: "audit", async execute() { return "ok"; },
      });
    },
  });
  const kernel = new Kernel([corePlugin, spy, assistantPlugin, sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  async function start(config = prompts, lookup = async () => evidence) {
    await kernel.start(profile("spy", "core", { id: "assistant", config },
      { id: "store-sqlite", config: { path: join(dir, "test.sqlite") } }));
    const pa = kernel.get(assistantKey);
    pa.start({
      lookup, send() {}, onError(error) { errors.push(error); },
      followUp(_check, reply) { replies.push(reply); },
    });
    return {
      pa, traces: kernel.get(traceStoreKey), memory: kernel.get(memoryStoreKey),
      checks: kernel.get(checkStoreKey), store: kernel.get(jobStoreKey),
    };
  }
  return { start, kernel, turns, closed, replies };
}

test("assistant validates both role instructions by JavaScript length", () => {
  for (const key of ["paPrompt", "shadowPrompt"]) {
    const full = "🧪".repeat(8000);
    assert.doesNotThrow(() => assistantPlugin.prepare({ [key]: full }));
    for (const value of [null, 0, {}, "a\0b", full + "a"]) {
      assert.throws(() => assistantPlugin.prepare({ [key]: value }), TypeError);
    }
  }
});

test("PA receives its own persona on open and resume while dispatch remains disabled", async t => {
  const app = await fixture(t, ({ resumeId }) => resumeId ? block({ jobs }) : check);
  const { pa, checks, store } = await app.start({ ...prompts, allowModelDispatch: false });
  for (const text of ["first", "second"]) assert.match((await pa.chat(text)).dispatchError, /关闭/);
  await pa.idle();
  assert.deepEqual(app.turns.map(t => t.resumeId), [undefined, "session-1"]);
  for (const { instructions, tools } of app.turns) {
    assert.match(instructions, /PA-专用指令.*\n.*只允许对话/);
    assert.doesNotMatch(instructions, /Shadow-专用指令|PASA_ACTIONS|审计员/);
    assert.equal(tools, "none");
  }
  assert.deepEqual([checks.list(), store.list()], [[], []]);
});

test("isolated Shadow opinion precedes PA decision, retaining original citations, roster, permissions and cause", async t => {
  const app = await fixture(t, ({ actor, text }) =>
    actor === "shadow" ? "依据充分" : text.startsWith("{") ? block({ jobs }) : check);
  const { pa, memory, traces, checks, store } = await app.start(prompts, async (_question, _stop, notes) =>
    [{ ...evidence[0], privateLookupMetadata: notes[0].content }]);
  memory.files.save({ scope: "shadow", path: "notes.md", content: "私有笔记" });
  memory.files.save({ scope: "pa", path: "notes.md", content: "PA-记忆" });
  const { checkId } = await pa.chat("核实后派发复查");
  await pa.idle();
  assert.equal(checks.get(checkId).status, "sent");
  assert.deepEqual(app.turns.map(t => t.actor), ["pa", "shadow", "pa"]);
  assert.deepEqual(app.closed, ["session-1", "session-2", "session-1"]);
  assert.ok(app.turns.every(t => t.tools === "none"));
  assert.deepEqual(app.turns.map(t => t.resumeId), [undefined, undefined, "session-1"]);
  const [first, review, decision] = app.turns;
  for (const turn of [first, decision]) {
    assert.match(turn.instructions, /PA-专用指令/);
    assert.match(turn.instructions, /<<<PASA_ACTIONS_V2>>>/);
    assert.doesNotMatch(turn.instructions, /审计员/);
    assert.match(turn.text, /本轮可用 Worker.*审计员/);
    assert.match(turn.text, /PA-记忆/);
    assert.doesNotMatch(turn.instructions + turn.text, /个人助手 Pasa|Shadow-专用指令|私有笔记/);
  }
  assert.equal(pa.status().runtimeSessionId, first.id);
  assert.match(review.instructions, /Shadow-专用指令/);
  assert.doesNotMatch(review.instructions, /PA-专用指令|PA-记忆|私有笔记|审计员|PASA_ACTIONS/);
  assert.deepEqual(JSON.parse(review.text), { question, evidence });
  const input = JSON.parse(decision.text);
  assert.deepEqual(input.evidence, evidence);
  assert.equal(input.shadowOpinion, "依据充分");
  assert.equal(input.requestId, checkId);
  assert.match(app.replies[0].text, /来源 j3 · 2026-01-01/);
  assert.deepEqual(store.list().map(j => j.workerId), ["audit"]);
  const events = traces.list({ traceId: checks.get(checkId).traceId });
  const chain = events.filter(e => ["runtime.turn", "shadow.lookup"].includes(e.operation));
  assert.deepEqual(chain.filter(e => e.phase === "started").map(e => e.actor), ["pa", "shadow", "shadow", "pa"]);
  for (let i = 1; i < chain.length; i++) assert.equal(chain[i].causationId, chain[i - 1].id);
  assert.equal(events.find(e => e.operation === "model").parentSpanId, chain[4].spanId);
  assert.equal(events.find(e => e.operation === "tool").actor, "shadow");
  assert.doesNotMatch(JSON.stringify(events), /private-|专用指令|合成|私有笔记|依据充分|PA-记忆/);
  assert.deepEqual(traces.list({ openOnly: true }), []);
});

test("blank prompts keep the fast path, and lack of evidence skips both extra turns", async t => {
  const app = await fixture(t, ({ text }) => text.startsWith("{") ? "已核实" : check);
  const first = await app.start({ paPrompt: " \t ", shadowPrompt: " \n " });
  await first.pa.chat("检索");
  await first.pa.idle();
  assert.deepEqual(app.turns.map(t => t.actor), ["pa", "pa"]);
  assert.match(app.turns[0].instructions, /^你是用户的个人助手 Pasa/);
  assert.ok(!("shadowOpinion" in JSON.parse(app.turns[1].text)));
  await app.kernel.stop();
  const next = await app.start(prompts, async () => []);
  await next.pa.chat("再查");
  await next.pa.idle();
  assert.equal(app.turns.length, 3);
  assert.match(app.replies[1].text, /没找到/);
});

test("a short Shadow instruction can also occur naturally in the opinion", async t => {
  const app = await fixture(t, ({ actor, text }) =>
    actor === "shadow" ? "结论有依据" : text.startsWith("{") ? "核实完成" : check);
  const { pa } = await app.start({ shadowPrompt: "结论" });
  await pa.chat("核实");
  await pa.idle();
  assert.equal(JSON.parse(app.turns[2].text).shadowOpinion, "结论有依据");
  assert.match(app.replies[0].text, /核实完成/);
});

test("a failed Shadow open remains visible without inventing a session or exposing provider errors", async t => {
  const app = await fixture(t, () => check, ({ instructions }) => {
    if (instructions.startsWith(prompts.shadowPrompt)) throw new Error("private-provider-error");
  });
  const { pa, traces } = await app.start();
  await pa.chat("test");
  await pa.idle();
  const failure = traces.list().find(e => e.operation === "runtime.turn" && e.phase === "failed");
  assert.equal(failure.actor, "shadow");
  assert.equal(failure.sessionId, null);
  assert.match(app.replies[0].text, /失败/);
  assert.doesNotMatch(JSON.stringify([app.replies, traces.list()]), /private-provider-error/);
  assert.deepEqual(traces.list({ openOnly: true }), []);
});

test("Shadow cannot dispatch via native or text actions, expose its prompt, or publish runtime failures", async t => {
  const invalid = [block({ jobs }), { type: "completed", structuredReply: { version: 2, text: "派发", jobs } },
    prompts.shadowPrompt, new Error("private-error")];
  const app = await fixture(t, ({ actor }) => {
    if (actor === "pa") return check;
    const answer = invalid.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const { pa, store, traces } = await app.start();
  for (let n = 0; n < 4; n++) {
    await pa.chat("test");
    await pa.idle();
  }
  assert.equal(app.turns.length, 8);
  assert.equal(app.replies.length, 4);
  for (const reply of app.replies) assert.match(reply.text, /失败/);
  assert.deepEqual(store.list(), []);
  assert.equal(traces.list().filter(e => e.operation === "runtime.turn" && e.phase === "failed").length, 4);
  assert.doesNotMatch(JSON.stringify([app.replies, traces.list()]), /private-|专用指令|PASA_ACTIONS/);
  assert.deepEqual(traces.list({ openOnly: true }), []);
});

for (const mode of ["cancel", "timeout", "restart"]) {
  test("Shadow releases the session and closes spans on " + mode, async t => {
    const started = Promise.withResolvers();
    let waiting = true;
    const app = await fixture(t, async ({ actor, text, signal }) => {
      if (actor === "pa") return text.startsWith("{") ? "核实完成" : check;
      if (!waiting) return "已确认";
      started.resolve();
      await delay(5000, undefined, { signal });
      return "late";
    });
    let state = await app.start({ ...prompts, timeoutMs: mode === "timeout" ? 1000 : 15000 });
    const { checkId } = await state.pa.chat("test");
    const { traceId } = state.checks.get(checkId);
    await started.promise;
    if (mode === "cancel") state.pa.dismiss(checkId);
    if (mode === "restart") {
      await app.kernel.stop();
      waiting = false;
      state = await app.start();
    }
    await state.pa.idle();
    assert.equal(app.turns[1].signal.aborted, true);
    assert.equal(app.closed.length, app.turns.length);
    assert.equal(state.checks.get(checkId).status, mode === "cancel" ? "cancelled" : "sent");
    assert.equal(app.replies.length, mode === "cancel" ? 0 : 1);
    if (mode === "restart") assert.match(app.replies[0].text, /核实完成/);
    if (mode === "timeout") assert.match(app.replies[0].text, /超时/);
    const phases = state.traces.list({ traceId }).filter(e => e.actor === "shadow" && e.operation === "runtime.turn");
    assert.deepEqual(phases.map(e => e.phase), mode === "restart"
      ? ["started", "interrupted", "started", "completed"]
      : ["started", mode === "timeout" ? "failed" : "interrupted"]);
    assert.deepEqual(state.traces.list({ openOnly: true }), []);
  });
}
