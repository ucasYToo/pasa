import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin, localLookup } from "@pasa/core";
import { localExecutorPlugin } from "@pasa/executor-local";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { checkStoreKey, jobStoreKey, memoryStoreKey, runtimeProviderKey, traceStoreKey } from "@pasa/types";
import { plugin, profile, userMessage } from "./fixtures.mjs";

const lookupAction = { shadow: { key: "report", question: "j1 报告" } };
const suggestion = { label: "继续", text: "请进一步核实。" };
const jobs = [{ key: "review", goal: "review" }];
function block(action) {
  return "收到。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(action) + "\n<<<END_PASA_ACTIONS>>>";
}
const evidence = [{ source: "j1", at: Date.UTC(2026, 5, 1), excerpt: "样本 37 人" }];

async function setup(t, answer) {
  const directory = await mkdtemp(join(tmpdir(), "pasa-shadow-"));
  const turns = [], replies = [], errors = [];
  let next = 0;
  const runtime = plugin("script", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "script",
        detect: async () => ({ interrupt: false, resume: false }),
        async open(options) {
          return {
            id: "s" + ++next,
            async *send(turn, signal) {
              turns.push({ ...turn, options });
              const result = await answer(userMessage(turn.text), signal);
              if (typeof result === "object") yield* result;
              else yield { type: "completed", finalAnswer: result };
            },
            async close() {},
          };
        },
      });
    },
  });
  const kernel = new Kernel([corePlugin, runtime, assistantPlugin, sqliteStorePlugin, localExecutorPlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(directory, { recursive: true, force: true });
  });
  async function start(overrides = {}) {
    await kernel.start(profile("core", "script", "assistant", "executor-local",
      { id: "store-sqlite", config: { path: join(directory, "test.sqlite") } }));
    const pa = kernel.get(assistantKey);
    pa.start({ send() {}, lookup: async () => evidence, onError(error) { errors.push(error); },
      followUp: (request, reply) => { replies.push({ request, reply }); }, ...overrides });
    return { pa, checks: kernel.get(checkStoreKey), jobs: kernel.get(jobStoreKey), traces: kernel.get(traceStoreKey) };
  }
  return { kernel, start, turns, replies, errors };
}

test("v2 preserves ordinary text, drops unsafe drafts and validates the complete action before submission", async (t) => {
  const app = await setup(t, (text) => {
    if (text === "native") return [{ type: "completed", structuredReply: {
      version: 2, text: "建议", suggestedReplies: [suggestion, { label: "授权", text: " /approve j1" }, null],
    } }];
    if (text === "untrusted") return [{ type: "text", text: block({ jobs }) }, { type: "completed" }];
    return text;
  });
  const { pa, jobs: store } = await app.start();
  assert.deepEqual(await pa.chat("native"), { text: "建议", suggestedReplies: [suggestion], jobs: [] });
  for (const text of ["untrusted", block({ jobs, ...lookupAction }), block({ jobs, extra: true }),
    block({ jobs }).slice(0, -3), block({ shadow: { ...lookupAction.shadow, workspace: "/" } })]) {
    const response = await pa.chat(text);
    assert.ok(response.dispatchError);
    assert.doesNotMatch(response.text, /PASA_ACTIONS/);
  }
  assert.deepEqual(store.list(), []);
  const result = await pa.chat(block({ jobs, suggestedReplies: [suggestion] }));
  assert.deepEqual(result.jobs, [{ id: "j1", status: "queued" }]);
  assert.deepEqual(result.suggestedReplies, [suggestion]);
  await pa.idle();
  assert.equal(store.list().length, 1);
});

test("Shadow releases PA, cites sources on the original trace and never reopens the foreground thread", async (t) => {
  const gate = Promise.withResolvers();
  const app = await setup(t, (text) => text === "A" ? block(lookupAction) : text === "B" ? "9" : "37 人");
  const { pa, checks, traces } = await app.start({ lookup: () => gate.promise });
  const { checkId } = await pa.chat("A");
  assert.equal(checkId, "r1");
  assert.equal(checks.get(checkId).status, "pending");
  assert.equal((await pa.chat("B")).text, "9");
  assert.deepEqual(app.replies, []);
  gate.resolve(evidence);
  await pa.idle();
  assert.equal(checks.get(checkId).status, "sent");
  assert.equal(app.replies.length, 1);
  assert.match(app.replies[0].reply.text, /37 人.*\n来源 j1 · 2026-06-01/);
  const trace = traces.list({ traceId: app.replies[0].request.traceId });
  assert.ok(trace.some((e) => e.actor === "shadow" && e.operation === "shadow.lookup"));
  const sessions = trace.filter((e) => e.phase === "started" && e.operation === "runtime.turn").map((e) => e.sessionId);
  assert.deepEqual(sessions, ["s1", "s3"]);
  assert.ok(app.turns.every((turn) => turn.options.tools === "none"));
  assert.doesNotMatch(JSON.stringify(trace), /报告|样本|37 人/);
  await app.kernel.stop();
  await (await app.start()).pa.idle();
  assert.equal(app.replies.length, 1);
});

test("cancellation and new sessions invalidate old checks, unrelated chat leaves the PA in control", async (t) => {
  const gate = Promise.withResolvers();
  const app = await setup(t, (text) => text.startsWith("{") ? block({ jobs }) : block(lookupAction));
  const { pa, checks, jobs: store } = await app.start({ lookup: () => gate.promise });
  await pa.chat("A");
  pa.dismiss("r1");
  await pa.chat("B");
  pa.newConversation();
  await pa.chat("C");
  await pa.chat("D");
  pa.dismiss("r4");
  gate.resolve(evidence);
  await pa.idle();
  assert.deepEqual(checks.list().map((c) => c.status), ["cancelled", "cancelled", "sent", "cancelled"]);
  assert.equal(app.replies.length, 1);
  assert.equal(app.replies[0].request.id, "r3");
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].traceId, checks.get("r3").traceId);
});

test("pending verification recovers, commits one job, then retries delivery without a second model call", async (t) => {
  const app = await setup(t, (text) => text === "A" ? block(lookupAction) : text === "review" ? "done" : block({ jobs }));
  const { pa } = await app.start({ lookup: () => new Promise(() => {}) });
  await pa.chat("A");
  await app.kernel.stop();
  const replay = await app.start({ followUp() { throw new Error("offline"); } });
  await replay.pa.idle();
  assert.equal(replay.checks.get("r1").status, "ready");
  assert.equal(replay.jobs.list().length, 1);
  assert.equal(app.errors[0].message, "offline");
  await app.kernel.stop();
  const final = await app.start();
  await final.pa.idle();
  assert.equal(final.checks.get("r1").status, "sent");
  assert.equal(app.turns.length, 3);
  assert.equal(app.replies.length, 1);
  assert.equal(final.jobs.get("j1").traceId, final.checks.get("r1").traceId);
  assert.deepEqual(final.traces.list({ openOnly: true }), []);
});

test("empty, failed and scoped lookups give an explicit answer and never broaden the search", async (t) => {
  const app = await setup(t, () => block(lookupAction));
  let n = 0;
  const { pa, jobs } = await app.start({ lookup: async () => { if (n++) throw new Error("secret"); return []; } });
  await pa.chat("A");
  await pa.chat("B");
  await pa.idle();
  assert.match(app.replies[0].reply.text, /没找到/);
  assert.match(app.replies[1].reply.text, /失败/);
  const memory = app.kernel.get(memoryStoreKey);
  memory.set("语言", "中文");
  memory.set("other", "secret");
  const lookup = localLookup(jobs, memory);
  assert.deepEqual((await lookup("语言")).map(({ excerpt }) => excerpt), ["中文"]);
  assert.deepEqual(await lookup("j99 报告"), []);
});

test("trace includes only reported usage and the lifecycle of tools, with no tool identifiers or arguments", async (t) => {
  const app = await setup(t, () => [
    { type: "tool", id: "secret-tool", phase: "started", args: "secret-args" },
    { type: "tool", id: "secret-tool", phase: "failed" },
    { type: "usage", usage: { inputTokens: 15, cachedInputTokens: 0, costUSD: -4, raw: "secret" } },
    { type: "completed", finalAnswer: "done" },
  ]);
  const { pa, traces } = await app.start();
  await pa.chat("x");
  const events = traces.list();
  assert.deepEqual(events.find((e) => e.operation === "model").usage, { inputTokens: 15, cachedInputTokens: 0 });
  assert.deepEqual(events.filter((e) => e.operation === "tool").map((e) => e.phase), ["started", "failed"]);
  assert.doesNotMatch(JSON.stringify(events), /secret/);
});
