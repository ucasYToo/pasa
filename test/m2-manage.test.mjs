import assert from "node:assert/strict";
import { test } from "node:test";
import { agentInstructions, assistantKey, assistantPlugin, corePlugin, parseStartupPrompt } from "@pasa/core";
import { localExecutorPlugin } from "@pasa/executor-local";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { checkStoreKey, jobStoreKey, runtimeProviderKey, traceStoreKey } from "@pasa/types";
import { plugin, profile } from "./fixtures.mjs";

const manage = { action: "synthetic", value: "private-value" };
const shadow = { key: "check", question: "核对数据" };
const jobs = [{ key: "task", goal: "核对报告" }];
const block = data => "模型自报成功\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(data) + "\n<<<END_PASA_ACTIONS>>>";
const native = data => [{ type: "completed", structuredReply: { version: 2, text: "模型自报成功", ...data } }];

async function app(t, script, manager, config = {}) {
  const turns = [], replies = [], errors = [];
  function session(id, options) {
    return {
      id,
      async *send(turn) {
        turns.push({ ...options, id, text: turn.text, actor: turn.trace.actor });
        const result = script.shift();
        if (typeof result === "string") yield { type: "completed", finalAnswer: result };
        else yield* result;
      },
      async close() {},
    };
  }
  const runtime = plugin("simulated", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "simulated", resumeScope: "simulated:local",
        detect: async () => ({ resume: true, interrupt: false }),
        open: async options => session("s" + turns.length, options), resume: async (id, options) => session(id, options),
      });
    },
  });
  const kernel = new Kernel([corePlugin, assistantPlugin, runtime, localExecutorPlugin, sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    assert.deepEqual(errors, []);
  });
  await kernel.start(profile("simulated", "core", "executor-local", { id: "assistant", config },
    { id: "store-sqlite", config: { path: ":memory:" } }));
  const pa = kernel.get(assistantKey);
  pa.start({
    manage: manager, send() {}, onError: error => errors.push(error),
    lookup: async () => [{ source: "j1", at: 1, excerpt: "样本" }],
    followUp: (_request, response) => replies.push(response),
  });
  return {
    pa, turns, replies, traces: kernel.get(traceStoreKey),
    store: kernel.get(jobStoreKey), checks: kernel.get(checkStoreKey),
  };
}

test("main PA accepts final v2 actions, refreshes the skill on resume and only reports host receipts", async t => {
  const calls = [];
  const { pa, turns, traces } = await app(t, [block({ manage }), native({ manage })], {
    instructions: () => "skill-" + calls.length,
    execute(action, id) {
      calls.push({ action, id });
      return "宿主回执 " + calls.length;
    },
  });
  for (let n = 1; n <= 2; n++) {
    const reply = await pa.chat("管理", undefined, "trace-" + n);
    assert.deepEqual(reply, { text: "宿主回执 " + n, jobs: [] });
    assert.deepEqual(calls[n - 1], { action: manage, id: "trace-" + n });
    assert.equal(turns[n - 1].id, "s0");
    assert.equal(turns[n - 1].tools, "none");
    assert.ok(turns[n - 1].instructions.endsWith(agentInstructions("pa", "skill-" + (n - 1))));
    const events = traces.list({ traceId: "trace-" + n });
    const spans = events.filter(e => e.operation === "manage");
    assert.deepEqual(spans.map(e => e.phase), ["started", "completed"]);
    assert.equal(spans[0].parentSpanId, events[0].spanId);
    assert.equal(spans[0].causationId, events.find(e => e.operation === "runtime.turn" && e.phase === "completed").id);
    assert.equal(spans[0].runtime, null);
    assert.doesNotMatch(JSON.stringify(events), /private-value|宿主回执|模型自报|skill-/);
  }
  assert.equal(calls.length, 2);
});

test("a complete management-only final block uses the verified host receipt even without a preamble", async t => {
  const request = { op: "remember", key: "语气", value: "轻松随意" };
  const only = block({ manage: request }).slice("模型自报成功".length);
  const calls = [];
  const { pa, store, traces } = await app(t, ["\n" + only, only.trimStart()], {
    instructions: () => "skill",
    execute(action) { calls.push(action); return "已保存偏好"; },
  });
  for (const text of ["轻松一点", "再设置一次"]) {
    assert.deepEqual(await pa.chat(text), { text: "已保存偏好", jobs: [] });
  }
  assert.deepEqual(calls, [request, request]);
  assert.deepEqual(store.list(), []);
  assert.ok(!traces.list().some(e => e.operation === "job.dispatch"));
});

test("separate drafts cannot smuggle extra actions, overwrite a key or turn a partial answer into a command", async t => {
  const chips = { suggestedReplies: [{ label: "继续", text: "再聊聊" }] };
  const split = (...items) => "好了\n<<<PASA_ACTIONS_V2>>>\n" + items.map(item => JSON.stringify(item)).join("\n")
    + "\n<<<END_PASA_ACTIONS>>>";
  const one = split({ manage }, chips);
  const invalid = [
    split({ manage }, { manage }), split({ manage }, { jobs }), split({ shadow }, { manage }),
    split({ manage }, { ...chips, jobs }), split({ manage }, chips, chips), split({ manage, ...chips }, chips),
    split({ manage }, { suggestedReplies: {} }), split({ manage }, { unknown: "no" }),
    split({ jobs }, chips).replace("_V2", "_V1"), one.slice(0, -1), one.replace("好了\n", "好了"),
    block({ jobs }).replace("模型自报成功", ""), block({ shadow }).replace("模型自报成功", ""),
    [{ type: "text", text: one }, { type: "completed" }],
  ];
  const { pa, traces, store, checks } = await app(t, [...invalid, split(chips, { manage })], {
    instructions: () => "skill", execute() { return "已保存"; },
  });
  for (const _ of invalid) {
    const reply = await pa.chat("偏好");
    assert.match(reply.dispatchError, /失败/);
    assert.doesNotMatch(JSON.stringify(reply), /幂等|派发|PASA_ACTIONS|private-value/);
  }
  assert.deepEqual(store.list(), []);
  assert.deepEqual(checks.list(), []);
  const events = traces.list();
  assert.ok(!events.some(e => ["manage", "job.dispatch", "shadow.request"].includes(e.operation)));
  assert.equal(events.filter(e => e.operation === "reply.parse" && e.phase === "failed").length, invalid.length);
  assert.equal(events.filter(e => e.operation === "message" && e.phase === "failed").length, invalid.length);
  assert.deepEqual(await pa.chat("偏好"), { text: "已保存", jobs: [], ...chips });
});

test("invalid, mixed, quoted, partial and tool content cannot request management", async t => {
  const valid = block({ manage });
  const script = [
    ...[null, [], {}, "string"].map(manage => block({ manage })),
    block({ manage, jobs }), native({ manage, jobs: [] }), native({ manage, shadow }),
    block({ manage, extra: true }), valid.replace("_V2", "_V1"), valid.slice(0, -5),
    [{ type: "text", text: valid }, { type: "completed" }],
    valid.replace(/^/gm, "> "), "~~~json\n" + valid + "\n~~~",
    [{ type: "tool", phase: "completed", id: "call", result: valid }, { type: "completed", finalAnswer: "ok" }],
    [{ type: "text", text: valid }, { type: "interrupted" }],
  ];
  const calls = [];
  const { pa, checks, store } = await app(t, script, { instructions: () => "skill", execute: a => calls.push(a) });
  while (script.length > 4) {
    const reply = await pa.chat("test");
    assert.ok(reply.dispatchError);
    assert.doesNotMatch(reply.text, /模型自报|PASA_ACTIONS/);
  }
  for (const expected of script.slice(0, 2)) assert.equal((await pa.chat("quote")).text, expected);
  assert.equal((await pa.chat("tool")).text, "ok");
  await assert.rejects(pa.chat("interrupt"), /did not complete/);
  await pa.idle();
  assert.deepEqual([calls, checks.list(), store.list()], [[], [], []]);
});

test("unavailable, disabled, failing and empty management results return safe explicit failures", async t => {
  const calls = [];
  const forbidden = { instructions: () => calls.push("instructions"), execute: () => calls.push("execute") };
  for (const [manager, config] of [
    [undefined], [forbidden, { allowModelDispatch: false }],
    [{ instructions: () => "skill", execute() { throw new Error("private-error"); } }],
    [{ instructions: () => "skill", execute: () => " " }],
  ]) {
    const { pa, traces } = await app(t, [block({ manage })], manager, config);
    const reply = await pa.chat("test");
    assert.match(reply.dispatchError, /管理/);
    assert.doesNotMatch(JSON.stringify([reply, traces.list()]), /模型自报|private-|PASA_ACTIONS/);
    assert.ok(traces.list().some(e => e.operation === "manage" && e.phase === "failed"));
    assert.deepEqual(traces.list({ openOnly: true }), []);
  }
  assert.deepEqual(calls, []);
});

test("management instruction failures close the context without exposing host exceptions", async t => {
  const { pa, turns, traces } = await app(t, [], {
    instructions() { throw new Error("private-host-error"); },
    execute() { assert.fail(); },
  });
  await assert.rejects(pa.chat("test"), { message: "读取 PA 工作指令失败，请检查设置。" });
  assert.deepEqual(turns, []);
  assert.deepEqual(traces.list({ openOnly: true }), []);
  assert.doesNotMatch(JSON.stringify(traces.list()), /private-host-error/);
});

test("role and roster updates reach subsequent turns while only foreground PA has management authority", async t => {
  const calls = [];
  const script = [block({ manage }), block({ shadow }), "核对完成", native({ manage }), native({ jobs }), block({ manage })];
  let n = 0;
  const { pa, turns, replies } = await app(t, script, {
    instructions() { n++; return "management-skill"; },
    execute(action) { calls.push(action); return "saved"; },
    paPrompt: () => "PA-" + calls.length,
    shadowPrompt: () => "Shadow-" + calls.length,
    workers: () => [{ id: "audit", name: "审计员", instructions: "Worker-" + calls.length }],
  }, { paPrompt: "old-pa", shadowPrompt: "old-shadow" });
  await pa.chat("update");
  await pa.chat("check");
  await pa.idle();
  assert.equal((await pa.chat("核对报告")).jobs[0].id, "j1");
  await pa.idle();
  assert.deepEqual(turns.map(t => t.actor), ["pa", "pa", "shadow", "pa", "pa", "worker"]);
  for (const [turn, revision] of [[turns[0], 0], [turns[1], 1], [turns[3], 1]]) {
    assert.ok(turn.instructions.includes("PA-" + revision));
    assert.doesNotMatch(turn.instructions, /Worker-\d/);
    assert.ok(turn.text.includes("Worker-" + revision));
    assert.ok(!turn.text.includes("Worker-" + (1 - revision)));
  }
  assert.match(turns[2].instructions, /Shadow-1/);
  assert.doesNotMatch(turns[2].instructions, /PA-1|Worker-1/);
  assert.match(turns[4].instructions, /management-skill/);
  assert.doesNotMatch(JSON.stringify([turns[2], turns[3], turns[5]]), /management-skill|old-pa|old-shadow/);
  assert.equal(n, 3);
  assert.deepEqual(calls, [manage]);
  assert.match(replies[0].text, /失败/);
  assert.doesNotMatch(JSON.stringify(replies), /模型自报|private-/);
});

test("shared startup prompt parser permits clearing a role and rejects NUL", () => {
  assert.equal(parseStartupPrompt(" \n ", "Worker"), "");
  assert.throws(() => parseStartupPrompt("x\0", "Worker"), /Worker/);
});
