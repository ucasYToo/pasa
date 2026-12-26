import assert from "node:assert/strict";
import { test } from "node:test";
import { workerToolCalls } from "../packages/channel-web/public/panels.js";
import { replay } from "../packages/cli/dist/trace.js";

const job = { id: "j1", traceId: "request" };
const start = {
  jobId: job.id, traceId: job.traceId, actor: "worker", operation: "tool", plugin: "core",
  id: "e1", sequence: 1, spanId: "first", occurredAt: 1000, durationMs: null, phase: "started",
  toolName: "webSearch", args: "PRIVATE_QUERY", result: "PRIVATE_RESULT",
};
const events = [
  start,
  { ...start, id: "e2", sequence: 2, spanId: "second", occurredAt: 1002, toolName: undefined },
  { ...start, id: "e3", sequence: 3, occurredAt: 1350, phase: "completed", toolName: undefined, durationMs: 350 },
  { ...start, id: "e4", sequence: 4, occurredAt: 1360, phase: "failed", spanId: "second", toolName: undefined, durationMs: 358 },
];

test("task details pair parallel tool calls as events arrive without counting the PA, Shadow or sibling jobs", () => {
  assert.deepEqual(workerToolCalls(events.slice(0, 1), job), [
    { name: "webSearch", at: 1000, phase: "started", durationMs: null },
  ]);
  const calls = workerToolCalls([
    ...events,
    { ...start, actor: "pa" }, { ...start, actor: "shadow" }, { ...start, jobId: "j2" },
    { ...start, traceId: "elsewhere" }, { ...start, operation: "model" },
  ], job);
  assert.deepEqual(calls, [
    { name: "webSearch", at: 1000, phase: "completed", durationMs: 350 },
    { name: undefined, at: 1002, phase: "failed", durationMs: 358 },
  ]);
});

test("CLI trace prints known and missing tool names without exposing arguments or results", () => {
  const output = replay({ list: () => events }, job.id);
  assert.match(output, /tool started\s+webSearch/);
  assert.match(output, /tool failed\s+名称未记录/);
  assert.doesNotMatch(output, /PRIVATE/);
});
