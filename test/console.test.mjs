import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "../packages/channel-web/public/admin.js";

const now = new Date(2026, 8, 9, 12).getTime();
const midnight = new Date(2026, 8, 9).getTime();
const message = (traceId, phase, at, durationMs = null) => ({
  traceId, spanId: "message-" + traceId, phase, occurredAt: at, operation: "message", durationMs,
});

test("overview counts PA messages once, keeps dispatch and Shadow decisions out of foreground latency", () => {
  const traces = [
    message("a", "started", midnight), message("a", "completed", midnight + 80, 80),
    message("a", "started", midnight), message("a", "completed", midnight + 80, 80),
    { ...message("a", "completed", midnight + 95, 2), operation: "runtime.turn", actor: "pa" },
    { ...message("b", "started", midnight + 20), jobId: "j1" },
    { ...message("b", "completed", midnight + 30, 10), jobId: "j1" },
    message("c", "started", now - 300), message("c", "completed", now - 200, 100),
    message("d", "started", now - 100), message("d", "failed", now - 90, 10),
    message("e", "started", now - 80),
    message("yesterday", "started", midnight - 21), message("yesterday", "completed", midnight - 1, 20),
    message("weekAgo", "started", new Date(2026, 8, 2, 23, 59).getTime()),
  ];
  const data = { jobs: [
    { createdAt: midnight - 1, status: "succeeded" }, { createdAt: midnight, status: "cancelled" },
    { createdAt: now - 40, status: "succeeded" }, { createdAt: now, status: "running" },
  ] };
  const stats = summarize(data, traces, now);
  assert.deepEqual(stats.days.map(day => day.turns), [0, 0, 0, 0, 0, 1, 4]);
  assert.deepEqual(stats.days.map(day => day.jobs), [0, 0, 0, 0, 0, 1, 3]);
  assert.equal(stats.succeeded, 1);
  assert.equal(stats.medianMs, 90);
  assert.deepEqual(stats.costs, { pa: null, worker: null });
});

test("overview distinguishes explicitly reported zero cost from unreported usage", () => {
  const model = (actor, costUSD, occurredAt = now) => ({ actor, occurredAt, operation: "model", usage: { costUSD } });
  const empty = summarize({ jobs: [] }, [], now);
  assert.equal(empty.medianMs, null);
  assert.equal(empty.today.turns, 0);
  const traces = [model("pa", 0), model("pa", null), model("worker", 0.25), model("worker", 0.5),
    model("worker", 5, midnight - 1), model("shadow", 1), { ...model("worker", 10), operation: "runtime.turn" }];
  assert.deepEqual(summarize({ jobs: [] }, traces, now).costs, { pa: 0, worker: 0.75 });
});

test("the same member has the same portrait on the roster and the activity views", async () => {
  const { avatarKey } = await import("../packages/channel-web/public/crew.js");
  const team = ["general", "writer", "code", "web"].map(id => ({ id }));
  assert.deepEqual(team.map(avatarKey), ["sprout", "fox", "pixel", "scout"]);
  assert.equal(avatarKey({ id: "writer", avatar: "shade" }, 3), "shade");
  assert.equal(avatarKey({ id: "writer", avatar: "constructor" }), "fox");
  assert.equal(avatarKey({ id: "helper", avatar: "orbit" }), "orbit");
});

test("member activity counts only attributed jobs, preserving the most recently updated task", async () => {
  const { memberActivity } = await import("../packages/channel-web/public/crew.js");
  const data = [
    { workerId: "general", status: "queued", updatedAt: 3 },
    { workerId: "general", status: "running", updatedAt: 5 },
    { workerId: "writer", status: "queued", updatedAt: 4 },
    { workerId: "general", status: "succeeded", updatedAt: 1 },
    { status: "running", updatedAt: 8 },
  ];
  const rows = memberActivity(data);
  assert.equal(rows.size, 2);
  assert.deepEqual(rows.get("general"), { count: 3, running: 1, queued: 1, recent: data[1] });
  assert.deepEqual(rows.get("writer"), { count: 1, running: 0, queued: 1, recent: data[2] });
});

test("task, chat and roster show pending delivery separately from the PA verdict", async () => {
  const { jobProgress } = await import("../packages/channel-web/public/panels.js");
  const job = { status: "succeeded", report: { outcome: "done" } };
  assert.equal(jobProgress(job), "ready");
  assert.equal(jobProgress({ ...job, deliveredAt: 30 }), "done");
  assert.equal(jobProgress({ ...job, deliveredAt: 30, report: { outcome: "unknown" } }), "unconfirmed");
  assert.equal(jobProgress({ status: "succeeded" }), "succeeded");
  assert.equal(jobProgress({ status: "interrupted" }), "interrupted");
});
