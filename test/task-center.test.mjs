import assert from "node:assert/strict";
import { test } from "node:test";
import { taskRows, taskTarget } from "../packages/channel-web/public/panels.js";
import { scheduleGroups, scheduleLabel } from "../packages/channel-web/public/schedules.js";
import { clubTarget } from "../packages/channel-web/public/club-model.js";

test("Task center separates PA rules from heartbeats and tracks partial changes by rule ID", () => {
  const patrol = { id: "garden", days: [1, 2, 3, 4, 5], time: "09:00", intervalMinutes: 30,
    until: "18:00", enabled: true, prompt: "巡查读书会的筹备进展" };
  const digest = { id: "brief", days: [5, 4], time: "11:30", enabled: true, notification: "always", prompt: "发简报" };
  const quiet = { ...digest, id: "archive", enabled: false, notification: "quiet" };
  const live = [digest, quiet, patrol, { ...patrol, id: "old" }];
  const saved = [{ ...digest, days: [4, 5] }, { ...patrol, intervalMinutes: 60 }, quiet, { ...digest, id: "new", notification: "auto" }];
  const { pa, shadow } = scheduleGroups(saved, live);
  assert.deepEqual(pa.map(row => row.state), ["已启用", "已暂停", "待生效"]);
  assert.deepEqual(shadow.map(row => [row.rule.id, row.state, row.removed]),
    [["garden", "待生效", false], ["old", "重载后移除", true]]);
  assert.equal(scheduleLabel(patrol), "周一至周五 09:00 至 18:00，每 30 分钟");
  assert.deepEqual(digest.days, [5, 4]);
  assert.deepEqual(scheduleGroups([], []), { pa: [], shadow: [] });
});

test("A schedule, its PA-assigned jobs and Shadow wakes open the right Club threads", () => {
  const e = { traceId: "origin", actor: "pa", operation: "schedule", spanId: "first", phase: "started", occurredAt: 100 };
  const wake = { ...e, actor: "shadow", operation: "shadow.wake", traceId: "wake", spanId: "second", occurredAt: 180 };
  const job = { traceId: e.traceId, id: "j3", workerId: "editor", status: "running", updatedAt: 120, goal: "编辑标题" };
  const rows = taskRows({
    data: {
      jobs: [job, { ...job, id: "j4", workerId: "writer", status: "queued", runtimeOverride: "codex" }],
      checks: [{ id: "c1", question: "核实活动时间", traceId: "who/when", status: "pending" }],
      activities: [{ origin: "pasa", jobId: "j3" }, { origin: "external", sessionId: "local", status: "running" }],
      paInputs: [
        { kind: "schedule", traceId: e.traceId, spanId: e.spanId, name: "brief", text: "private" },
        { kind: "schedule", traceId: "other", spanId: e.spanId, name: "other" },
      ],
    },
    traces: [
      e, { ...e, phase: "completed", occurredAt: 145, durationMs: 45 }, wake,
      { ...wake, spanId: "observer", parentSpanId: "local-origin", phase: "observed" },
    ],
  });
  const find = id => rows.find(row => row.id === id);
  assert.equal(rows.length, 6);
  assert.equal(find("first").title, "定时任务 · brief");
  assert.equal(find("first").source.createdAt, 100);
  assert.equal(find("first").progress, "completed");
  assert.equal(find("j4").runtime, "codex");
  assert.equal(find("j3").scheduled, true);
  assert.deepEqual(clubTarget(taskTarget(find("j3"))), { role: "worker", id: "editor", key: "j3", tab: "chat" });
  assert.deepEqual(clubTarget(taskTarget(find("j4"), "trace")), { role: "worker", id: "writer", key: "j4", tab: "trace" });
  assert.deepEqual(clubTarget(taskTarget(find("first"))), { role: "pa", focus: "origin", tab: "trace" });
  assert.deepEqual(clubTarget(taskTarget(find("second"))), { role: "shadow", focus: "wake", tab: "trace" });
  assert.deepEqual(clubTarget(taskTarget(find("c1"))), { role: "shadow", focus: "who/when", tab: "trace" });
  assert.equal(taskTarget(find("local")), undefined);
  assert.doesNotMatch(JSON.stringify(rows), /private|other/);
});

test("Historical triggers never inherit the current rule name or substitute a manual session", () => {
  const [row] = taskRows({
    current: { active: { schedules: [{ id: "changed", prompt: "updated" }] } }, data: {},
    traces: [{ traceId: "historical", spanId: "r", operation: "schedule", actor: "pa", phase: "interrupted" }],
  });
  assert.equal(row.title, "PA 定时任务");
  assert.equal(row.progress, "interrupted");
  assert.equal(taskTarget({ type: "job", source: { traceId: "old" } }), "pa/trace/old");
  assert.equal(taskTarget({ type: "local", source: { sessionId: "external", traceId: "old" } }), undefined);
});
