import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantKey, sessionServiceKey, ShadowInbox, workerDayStart } from "@pasa/core";
import { conversationStoreKey, memoryFileLimit } from "@pasa/types";
import { startClock } from "../packages/cli/dist/clock.js";
import { consolidateWorker } from "../packages/core/dist/daily.js";
import { memoryNote, workerArchive } from "../packages/core/dist/memory.js";
import { workerHandoffs } from "../packages/core/dist/worker-daily.js";
import { localMemory } from "../packages/store-sqlite/dist/memory-files.js";

const at = new Date(2028, 2, 1, 4, 20);
const end = at.getTime();
const start = new Date(2028, 1, 29, 3).getTime();
const scope = "worker:writer";
const result = JSON.stringify({ facts: "新的专题", todos: "待核对", core: "新摘要" });
const note = (n, extra) => ({
  id: "j" + n, status: "succeeded", workerId: "writer", updatedAt: start + n,
  sessionId: "thread-" + n, goal: "PRIVATE_GOAL", output: "答复 " + n, ...extra,
});

test("the daily slot follows live host time, never twice on the same day, including a restart and a time change", async () => {
  const slots = new Map(), calls = [];
  const assistant = {
    shadowStatus: () => ({ runtimeId: "scripted" }),
    async rollover(_, signal, date, settings) {
      calls.push({ date, settings });
    },
  };
  const kernel = new Map([[assistantKey, assistant], [conversationStoreKey, slots], [sessionServiceKey, { runtimeId: "scripted" }]]);
  const prefs = { active: { schedules: [], dailyMemory: { time: "04:20", prompt: "group by project" } } };
  const tick = async date => {
    await startClock(kernel, prefs, {}, assert.fail, new AbortController().signal, () => date)();
  };
  await tick(new Date(2028, 2, 1, 3));
  await tick(at);
  await tick(at);
  assert.deepEqual(calls, [{ date: at, settings: prefs.active.dailyMemory }]);
  prefs.active.dailyMemory = { time: "09:45", prompt: "group by task" };
  await tick(new Date(2028, 2, 1, 9, 45));
  assert.equal(calls.length, 1);
  await tick(new Date(2028, 2, 2, 9, 45));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].settings, prefs.active.dailyMemory);
  slots.set("daily:boundary", String(new Date(2028, 2, 3, 2).getTime()));
  await tick(new Date(2028, 2, 3, 9, 45));
  assert.equal(calls.length, 2, "a restart after the PA commit must not rotate sessions twice");
  assert.equal(workerDayStart(new Date(end - 1), "04:20", start), start);
  assert.equal(workerDayStart(at, "04:20", start), end);
  assert.equal(workerDayStart(new Date(2028, 2, 1, 10), "09:45", end), end);
  assert.equal(workerDayStart(new Date(2028, 2, 2, 1), "01:15", end), end);
});

test("all sessions of one member merge incrementally, preserving exact source chunks and manual core text", async () => {
  const memory = localMemory(":memory:");
  const files = memory.files;
  files.save({ scope, path: "core.md", content: "手写前言\n" });
  const large = "x".repeat(memoryFileLimit - 1) + "🌷" + "文".repeat(memoryFileLimit * 3);
  const entries = [note(1, { output: large }), note(2), note(3), note(4), note(5)];
  const seen = [];
  await consolidateWorker(memory, entries, at, "项目顺序", async text => {
    assert.match(text, /项目顺序/);
    const { current, sources } = JSON.parse(text.split("\n").at(-1));
    assert.doesNotMatch(text, /PRIVATE_GOAL|thread-/);
    assert.ok(sources.every(s => s.content.isWellFormed()));
    if (seen.length) assert.equal(current.facts, "新的专题");
    seen.push(...sources);
    return result;
  });
  assert.deepEqual([...new Set(seen.map(s => s.jobId))], entries.map(e => e.id));
  assert.equal(seen.filter(s => s.jobId === "j1").map(s => files.get(scope, s.path).content).join(""), large);
  const core = files.get(scope, "core.md").content;
  assert.ok(core.startsWith("手写前言\n"));
  assert.equal(core.match(/新摘要/g).length, 1);
  const previous = files.list(scope);
  await consolidateWorker(memory, entries, at, "", assert.fail);
  assert.deepEqual(files.list(scope), previous);
  assert.doesNotMatch(memoryNote(memory, scope), /新的专题|答复/);
  assert.match(workerArchive(memory, "writer", "参考成员记忆 notes/facts.md"), /新的专题/);
  assert.match(workerArchive(memory, "writer", "Use Worker memory notes/facts.md."), /新的专题/);
  assert.match(workerArchive(memory, "writer", "成员记忆 raw/2028-02-29/j4.md"), /答复 4/);
  assert.doesNotMatch(workerArchive(memory, "other", "成员记忆 raw/2028-02-29/j4.md"), /答复/);
  assert.equal(workerArchive(memory, "writer", "成员记忆 ../other/notes/facts.md"), "");
});

test("revision conflicts or invalid later batches cannot leave partial Worker files", async () => {
  const memory = localMemory(":memory:");
  const entry = note(1, { output: "a".repeat(memoryFileLimit * 4) });
  let n = 0;
  await assert.rejects(consolidateWorker(memory, [entry], at, "", async () => ++n === 1 ? result : "{}"), /日结回复格式/);
  assert.equal(n, 2);
  assert.equal(memory.files.list(scope).length, 0);
  await assert.rejects(consolidateWorker(memory, [note(1)], at, "", async () => {
    memory.files.save({ scope, path: "notes/facts.md", content: "主人刚刚编辑" });
    return result;
  }), /记忆已变更/);
  assert.deepEqual(memory.files.list(scope).map(f => f.content), ["主人刚刚编辑"]);
  await assert.rejects(consolidateWorker(memory, [note(1), note(2, { workerId: "other" })], at, "", assert.fail), /同一成员/);
});

test("Shadow observes per-member success and failure, skipping public, idle and unrelated jobs at both boundaries", async () => {
  const inbox = new ShadowInbox(), memory = localMemory(":memory:");
  const jobs = [
    note(4, { workerId: "broken" }), note(7, { updatedAt: end - 1 }), note(1, { updatedAt: start }),
    note(2, { updatedAt: start - 1 }), note(3, { updatedAt: end }), note(5, { status: "cancelled" }),
    note(6, { workerId: "search" }), note(8, { workerId: "removed" }), note(9, { status: "failed" }),
    note(10, { workerId: "off" }),
  ];
  const inputs = [];
  const counts = await workerHandoffs({
    inbox, memory, jobs: { list: () => jobs }, start, end, at, prompt: "",
    executor: { workers: [{ id: "idle" }, { id: "search", capabilities: ["web.search"] }, { id: "writer" }, { id: "broken" }, { id: "off", memoryReview: false }] },
    sessions: { async runTurn(text, signal, options) {
      inputs.push(JSON.parse(text.split("\n").at(-1)).sources.map(s => s.jobId));
      options.onOpen("private-thread");
      return [{ type: "completed", finalAnswer: inputs.length === 1 ? "not JSON" : result }];
    } },
    trace: { child: () => ({ traceId: "night", spanId: "member", occurredAt: end }), end() {} },
    persona: () => "", timeoutMs: 3000, stop: new AbortController().signal,
  });
  assert.deepEqual(inputs, [["j4"], ["j1", "j7"]]);
  assert.deepEqual(counts, { reviewed: 1, failed: 1 });
  assert.deepEqual(memory.files.list("worker:off"), []);
  assert.deepEqual(inbox.snapshot().shadowTurns.map(t => t.status), ["failed", "completed"]);
  assert.doesNotMatch(JSON.stringify(inbox.snapshot()), /答复|新摘要/);
  assert.equal(memory.files.list("worker:broken").length, 0);
  assert.equal(memory.files.get(scope, "notes/todos.md").content, "待核对");
});
