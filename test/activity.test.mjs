import assert from "node:assert/strict";
import { test } from "node:test";
import { runningActivities, sessionObserverPlugin, shadowTriggersPlugin, shadowWakeEvent } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { activityViewKey, externalSessionEvent, jobStoreKey, observationProviderKey, traceEvent, traceStoreKey } from "@pasa/types";
import { plugin, profile } from "./fixtures.mjs";

const database = { id: "store-sqlite", config: { path: ":memory:" } };
const observer = { id: "session-observer", config: { workspaces: ["project"] } };
const event = {
  runtime: "codex", machine: "laptop", sessionId: "j1", workspace: "project",
  instanceId: "instance-a", origin: "external", kind: "session.start",
  eventId: "start", sequence: 1, status: "running", updatedAt: 100, summary: "检查构建",
};

function harness(t) {
  const received = [];
  const wakes = [];
  const traces = [];
  const subscriptions = [];
  let closed = 0;
  const provider = plugin("fixture", {
    provides: { [observationProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.on(externalSessionEvent, (entry) => { received.push(entry); });
      ctx.on(traceEvent, (entry) => { traces.push(entry); });
      ctx.on(shadowWakeEvent, (entry) => { wakes.push(entry); });
      ctx.provide(observationProviderKey, {
        subscribe(workspaces, receive) {
          subscriptions.push({ workspaces, receive });
          return () => { closed++; };
        },
      });
    },
  });
  const kernel = new Kernel([provider, sessionObserverPlugin, sqliteStorePlugin, shadowTriggersPlugin]);
  t.after(() => kernel.stop());
  return { kernel, subscriptions, received, traces, wakes, closed: () => closed };
}

test("observation requires opt-in and filters before publication and after unload", async (t) => {
  const { kernel, subscriptions, received, closed } = harness(t);
  await kernel.start(profile("fixture", database));
  assert.equal(subscriptions.length, 0);
  await kernel.stop();
  for (const config of [undefined, { workspaces: [] }, { workspaces: [""] }]) {
    await assert.rejects(kernel.start(profile("fixture", database, { ...observer, config })), /Invalid configuration/);
  }
  assert.equal(subscriptions.length, 0);
  await kernel.start(profile(observer, "fixture", database));
  const [{ workspaces, receive }] = subscriptions;
  assert.deepEqual(workspaces, ["project"]);
  await receive({ ...event, workspace: "project-other" });
  await receive({ ...event, summary: { prompt: "private" } });
  await receive({ ...event, sequence: NaN });
  assert.deepEqual(received, []);
  const view = kernel.get(activityViewKey);
  assert.deepEqual(view.list(), []);
  await receive({ ...event, prompt: "private", sourceCode: "private", access: "managed" });
  assert.deepEqual(received, [{ ...event, trace: received[0].trace }]);
  assert.doesNotMatch(JSON.stringify(received), /private/);
  assert.doesNotMatch(JSON.stringify(view.list()), /private|managed/);
  await kernel.stop();
  await receive({ ...event, eventId: "late", sequence: 2 });
  assert.equal(received.length, 1);
  assert.equal(closed(), 1);
});

test("external sessions deduplicate by identity and cursor and never acquire job control", async (t) => {
  const { kernel, subscriptions, received } = harness(t);
  await kernel.start(profile("fixture", observer, database));
  const jobs = kernel.get(jobStoreKey);
  const job = jobs.enqueue("build");
  assert.equal(job.id, event.sessionId);
  const [{ receive }] = subscriptions;
  await receive(event);
  await receive({ ...event, sequence: 3, eventId: "wait", kind: "turn.stop", status: "waiting-input", updatedAt: 300 });
  await receive({ ...event, sequence: 2, eventId: "stale", updatedAt: 400 });
  await receive({ ...event, sequence: 4, eventId: "start" });
  const view = kernel.get(activityViewKey);
  assert.equal(received.length, 2);
  assert.equal(view.list()[1].status, "waiting-input");
  await receive({ ...event, sequence: 4, eventId: "lost", kind: "state", status: "unknown", updatedAt: 500 });
  await receive({ ...event, runtime: "claude-code", status: "completed", updatedAt: 200 });
  await receive({ ...event, machine: "desktop", status: "error", summary: null });
  const [managed, ...observed] = view.list();
  assert.deepEqual(managed, {
    origin: "pasa", access: "managed", jobId: job.id, status: "queued", summary: "build", updatedAt: job.updatedAt,
  });
  assert.deepEqual(observed.map((activity) => activity.status), ["unknown", "completed", "error"]);
  assert.ok(observed.every((item) => item.origin === "external" && item.access === "observe" && !("jobId" in item)));
  assert.equal(jobs.list().length, 1);
  assert.deepEqual(Object.keys(view), ["list"]);
});

test("one hook feed drives trace, activity, Shadow wakes and patrol without counting a worker twice", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 50_000 });
  const { kernel, subscriptions, received, traces, wakes } = harness(t);
  await kernel.start(profile("fixture", observer, database, "shadow-triggers"));
  assert.equal(subscriptions.length, 1);
  const [{ receive }] = subscriptions;
  const view = kernel.get(activityViewKey);
  const jobs = kernel.get(jobStoreKey);
  const worker = jobs.enqueue("managed task");
  jobs.claim(worker.id);
  const start = { ...event, origin: "unknown", sessionId: "worker-session" };
  await receive(start);
  assert.equal(view.list().length, 1);
  assert.deepEqual(received, []);
  jobs.bindSession(worker.id, start.sessionId, "test");
  await receive({ ...start, origin: "worker" });
  assert.deepEqual(received, []);
  await receive({ ...start, origin: "worker", jobId: worker.id });
  await receive({ ...start, origin: "external", kind: "session.end", sequence: 2, eventId: "erroneous" });
  assert.equal(view.list().length, 1);
  assert.equal(traces[0].traceId, worker.traceId);
  assert.equal(traces[0].jobId, worker.id);
  assert.equal(traces[0].actor, "worker");
  t.mock.timers.tick(1000);
  assert.deepEqual(wakes, []);

  await receive({ ...event, origin: "unknown", eventId: "progress", kind: "state", sequence: 2 });
  await receive(event);
  await receive(event);
  assert.equal(view.list().length, 2);
  assert.deepEqual(runningActivities(view).map((item) => item.origin), ["pasa", "external"]);
  t.mock.timers.tick(100);
  assert.equal(wakes.length, 1);
  assert.equal(wakes[0].changes[0].trace.id, traces[1].id);
  await receive({ ...event, sequence: 3, kind: "turn.stop", status: "waiting-input", eventId: "turn" });
  t.mock.timers.tick(1000);
  assert.equal(wakes.length, 1);
  assert.equal(runningActivities(view).length, 1);
  const end = { ...event, sequence: 4, kind: "session.end", status: "completed", eventId: "end" };
  await receive(end);
  await receive(end);
  t.mock.timers.tick(1000);
  assert.equal(wakes.length, 2);
  assert.equal(wakes[1].changes[0].kind, "session.end");
  assert.deepEqual(traces, kernel.get(traceStoreKey).list());
  assert.deepEqual(traces, received.map((item) => item.trace));
  assert.equal(new Set(traces.slice(1).map((item) => item.traceId)).size, 1);
  assert.doesNotMatch(JSON.stringify(traces), /检查构建|managed task|laptop|project/);
});
