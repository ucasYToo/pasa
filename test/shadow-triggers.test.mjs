import assert from "node:assert/strict";
import { test } from "node:test";
import { runningActivities, shadowTriggersPlugin, shadowWakeEvent } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { activityViewKey, externalSessionEvent } from "@pasa/types";
import { plugin, profile } from "./fixtures.mjs";

const start = {
  runtime: "codex", machine: "local", sessionId: "s1", instanceId: "i1", workspace: "project",
  origin: "external", kind: "session.start", status: "running", summary: null,
  eventId: "a", sequence: 1, updatedAt: 1,
  trace: {
    id: "e1", schemaVersion: 1, sequence: 1, occurredAt: 1, actor: "external", plugin: "session-observer",
    runtime: "codex", operation: "session.start", phase: "observed", durationMs: null, traceId: "tr1",
    spanId: "span1", parentSpanId: null, causationId: null, sessionId: "s1", jobId: null,
  },
};

async function harness(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const batches = [];
  let emit;
  const source = plugin("activity-source", {
    provides: { [activityViewKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(activityViewKey, { list: () => [] });
      ctx.on(shadowWakeEvent, ({ changes }) => { batches.push(changes); });
      emit = (change) => ctx.emit(externalSessionEvent, { ...start, ...change });
    },
  });
  const kernel = new Kernel([shadowTriggersPlugin, source]);
  t.after(() => kernel.stop());
  await kernel.start(profile("shadow-triggers", "activity-source"));
  return { kernel, batches, emit };
}

test("Shadow only wakes on verified external session boundaries", async (t) => {
  const { batches, emit } = await harness(t);
  for (const origin of ["pa", "worker", "unknown"]) {
    await emit({ origin });
    await emit({ origin, kind: "session.end" });
  }
  for (const kind of ["turn.start", "turn.stop", "state"]) await emit({ kind });
  t.mock.timers.tick(1000);
  assert.deepEqual(batches, []);
  await emit(start);
  await emit({ eventId: "b", sequence: 2 });
  await emit({ kind: "session.end", status: "completed", eventId: "c", sequence: 3 });
  t.mock.timers.tick(99);
  assert.deepEqual(batches, []);
  t.mock.timers.tick(1);
  assert.deepEqual(batches[0].map(({ eventId }) => eventId), ["a", "c"]);
  assert.equal(batches[0][0].trace, start.trace);
});

test("Shadow deduplicates per launch, batches bursts and spaces wake-ups", async (t) => {
  const { batches, emit } = await harness(t);
  await emit(start);
  t.mock.timers.tick(100);
  assert.deepEqual(batches, [[start]]);
  await emit({ eventId: "replayed" });
  await emit({ eventId: "restarted", instanceId: "i2" });
  await emit({ eventId: "other-machine", machine: "other" });
  await emit({ eventId: "other-runtime", runtime: "claude-code" });
  await emit({ eventId: "other-session", sessionId: "s2" });
  t.mock.timers.tick(999);
  assert.equal(batches.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(batches[1].map(({ eventId }) => eventId),
    ["restarted", "other-machine", "other-runtime", "other-session"]);
});

test("unload cancels pending Shadow wake-ups", async (t) => {
  const { kernel, batches, emit } = await harness(t);
  const clear = t.mock.method(globalThis, "clearTimeout");
  await emit(start);
  await kernel.stop();
  assert.equal(clear.mock.callCount(), 1);
  t.mock.timers.tick(1000);
  assert.deepEqual(batches, []);
});

test("Shadow patrol reads current running jobs and observed sessions only", () => {
  const job = { origin: "pasa", access: "managed", jobId: "j1", status: "running" };
  const session = { ...start, access: "observe" };
  const items = [job, session, { ...job, status: "queued" }, { ...session, status: "unknown" }];
  const view = { list: () => items };
  assert.deepEqual(runningActivities(view), [job, session]);
  session.status = "waiting-input";
  assert.deepEqual(runningActivities(view), [job]);
});
