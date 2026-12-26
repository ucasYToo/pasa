import assert from "node:assert/strict";
import { test } from "node:test";
import { shadowRows } from "../packages/channel-web/public/shadow-chat.js";
import { clubTarget } from "../packages/channel-web/public/club-model.js";
import { recordedObservation } from "@pasa/core";

const data = { messages: [], jobs: [], shadowTurns: [] };
const observation = { traceId: "a", spanId: "one", kind: "observe", status: "completed",
  at: 2, finishedAt: 5, input: "/job --worker art --new 做一张海报", output: "注意尺寸" };

test("Shadow groups the actual input, the PA copy and a later observation without duplicating the user", () => {
  const rows = shadowRows({ ...data, shadowTurns: [observation], messages: [
    { traceId: "a", role: "user", text: observation.input, at: 1 },
    { traceId: "a", role: "pa", text: "我来安排", at: 3 },
    { traceId: "b", role: "user", text: "新消息", at: 4 },
    { traceId: "b", role: "pa", text: "未完成的回复", at: 6, status: "pending" },
  ] });
  assert.deepEqual(rows.map(r => r.text), ["做一张海报", "我来安排", "新消息", "注意尺寸"]);
  assert.deepEqual(rows.map(r => r.spanId), ["one", undefined, undefined, "one"]);
  assert.equal(rows[0].member, "art");
  assert.equal(rows.at(-1).quiet, undefined);
});

test("Shadow distinguishes quiet schedule copies, observed schedules and command receipts", () => {
  const rows = shadowRows({ ...data, shadowTurns: [observation], paInputs: [
    { kind: "schedule", traceId: "a", at: 1, text: "duplicate" },
    { kind: "schedule", traceId: "b", at: 6, text: "提醒" },
    { kind: "brief", traceId: "b", at: 7, text: "仅 PA 收到" },
  ], messages: [
    { role: "user", traceId: "c", text: "/memory" },
    { role: "pa", traceId: "c", text: "PRIVATE" },
    { role: "pa", traceId: "d", kind: "system", text: "PRIVATE" },
    { role: "pa", traceId: "b", text: "记好了", at: 8, quiet: true },
    { role: "pa", traceId: "e", text: '回显 用户明确保存的记忆：{"n":"PRIVATE"}', at: 9 },
  ] });
  assert.deepEqual(rows.map(r => r.title), ["同步消息", "观察意见", "定时消息", "PA 回复", "PA 回复"]);
  assert.equal(rows[3].quiet, true);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|duplicate|仅 PA 收到/);
});

test("Historical job reviews require a real Shadow span, never report host fallbacks as Shadow output", () => {
  const job = { id: "j2", traceId: "t", status: "failed", goal: "目标", review: { text: "系统兜底", at: 12 } };
  const snapshot = { ...data, jobs: [job] };
  const trace = { actor: "shadow", traceId: "t", jobId: "j2" };
  const read = { ...trace, spanId: "read", parentSpanId: "review", operation: "runtime.turn", occurredAt: 7, phase: "started" };
  const failed = { ...trace, spanId: "review", operation: "shadow.review", occurredAt: 11, phase: "failed" };
  assert.deepEqual(shadowRows(snapshot, [failed]), []);
  const [input, output] = shadowRows(snapshot, [read, failed]);
  assert.equal(input.text, "执行出错，没有可用结果");
  assert.equal(output.spanId, "read");
  assert.equal(output.state, "failed");
  assert.equal(output.text, undefined);
  const events = [read, { ...failed, phase: "completed" }];
  const reviewed = { ...snapshot, jobs: [{ ...job, status: "succeeded", output: "正文", review: { text: "符合要求" } }] };
  assert.deepEqual(shadowRows(reviewed, events).map(r => r.text), ["正文", "符合要求"]);
  assert.equal(shadowRows({ ...reviewed, shadowTurns: [{ kind: "review", jobId: "j2", at: 7 }] }, events).length, 2);
});

test("Shadow opens on read-only chat, preserves activity and links to the exact turn", () => {
  assert.equal(clubTarget("#shadow-agent").tab, "chat");
  assert.equal(clubTarget("#shadow-agent/activity").tab, "activity");
  assert.deepEqual(clubTarget("#shadow-agent/trace/a%2Fb/c%20d"), { role: "shadow", tab: "trace", focus: "a/b", span: "c d" });
});

test("Shadow observation replay requires matching spans and never fabricates a reply from metadata", () => {
  const root = { traceId: "a", actor: "shadow", operation: "shadow.observe", spanId: "obs", phase: "completed", occurredAt: 6 };
  const turn = { ...root, operation: "runtime.turn", phase: "started", spanId: "one", parentSpanId: "obs", occurredAt: 2 };
  const events = [turn, root];
  assert.deepEqual(shadowRows(data, [root]), []);
  assert.deepEqual(shadowRows(data, [turn, { ...root, traceId: "other" }]), []);
  const [meta] = shadowRows(data, events);
  assert.equal(meta.kind, "history");
  assert.equal(meta.text, undefined);
  assert.equal(meta.spanId, "one");
  const saved = new Map([["one", { input: "周末去哪？", header: "来自小蓝的微信消息", output: "确认地点" }]]);
  const rows = shadowRows(data, events, saved);
  assert.deepEqual(rows.map(r => r.text), ["周末去哪？", "确认地点"]);
  assert.equal(rows[0].replay, true);
  const live = shadowRows({ ...data, shadowTurns: [observation] }, events, saved);
  assert.deepEqual(live.map(r => r.text), ["做一张海报", "注意尺寸"]);
  const interrupted = shadowRows(data, [turn, { ...root, phase: "interrupted" }], saved);
  assert.equal(interrupted[1].state, "interrupted");
  assert.equal(interrupted[1].text, undefined);
});

test("replay projects only the actual Shadow request and accepted note, including resident envelopes", () => {
  const message = { header: "来自小蓝的微信消息", request: "周末去哪？", recent: ["PRIVATE"], shared: "PRIVATE" };
  const turn = { actor: "shadow", status: "completed", instructions: "PRIVATE", input: JSON.stringify(message),
    output: '{"note":"[!important] 日程冲突","daily":"预留周六"}' };
  const expected = { header: message.header, input: message.request, output: "日程冲突", important: true, note: "预留周六" };
  assert.deepEqual(recordedObservation(turn), expected);
  assert.deepEqual(recordedObservation({ ...turn, input: "【内部事件】\n" + turn.input + "\n【本轮输出要求】\nPRIVATE" }), expected);
  assert.deepEqual(recordedObservation({ ...turn, output: '{"note":""}' }), { header: message.header, input: message.request, quiet: true });
  assert.deepEqual(recordedObservation({ ...turn, status: "failed" }), { header: message.header, input: message.request });
  for (const change of [{ actor: "pa" }, { jobId: "j1" }, { output: "PRIVATE" }, { input: "PRIVATE" }, { status: "running" }]) {
    assert.equal(recordedObservation({ ...turn, ...change }), undefined);
  }
});
