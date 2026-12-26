import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { assistantPlugin, corePlugin } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { activityViewKey, jobExecutorKey, jobStoreKey, runtimeProviderKey, traceEvent, traceStoreKey } from "@pasa/types";
import { insightPlugin } from "../packages/cli/dist/host.js";
import { intervene, management } from "../packages/cli/dist/management.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { parseSchedules, startSchedules } from "../packages/cli/dist/schedules.js";
import { plugin, profile } from "./fixtures.mjs";

const morning = { id: "am", days: [1, 2, 3, 4, 5], time: "09:00", prompt: "轻松一点，汇总在办任务。", enabled: true };
const hourly = { ...morning, intervalMinutes: 60, until: "11:00" };
const localDate = (day, hour, minute) => new Date(2026, 0, day, hour, minute); // Jan 4 is Sunday.

test("schedule settings validate full local times, weekdays, unique IDs and bounded same-day intervals", () => {
  const rows = [morning, { ...hourly, id: "sun", days: [7], enabled: false },
    ...["auto", "always", "quiet"].map(notification => ({ ...hourly, id: notification, notification }))];
  assert.deepEqual(parseSchedules(rows), rows);
  assert.deepEqual(parseSchedules([]), []);
  for (const value of [null, "09:00", {}, [undefined], [morning, morning], [[morning]]]) {
    assert.throws(() => parseSchedules(value), TypeError);
  }
  for (const bad of [
    { id: "" }, { id: "a b" }, { id: "a".repeat(65) }, { days: [] }, { days: [1, 1] }, { days: [1, 8] },
    { days: [0] }, { days: [1.5] }, { days: ["1"] }, { time: "9:00" }, { time: "24:00" }, { time: "20:60" },
    { enabled: "on" }, { prompt: " " }, { prompt: "a\0b" }, { prompt: "A".repeat(16001) }, { channel: "web" },
    { intervalMinutes: 10 }, { until: "10:00" }, { intervalMinutes: 2, until: "08:00" },
    { executor: "worker" }, ...[undefined, null, true, "", "silent"].map(notification => ({ notification })),
    ...[0, 1.1, 1440, "2"].map(intervalMinutes => ({ intervalMinutes, until: "11:00" })),
  ]) assert.throws(() => parseSchedules([{ ...morning, ...bad }]), TypeError);
});

async function fixture(t, answer = () => "早上好，任务在运行。") {
  const directory = await mkdtemp(join(tmpdir(), "pasa-schedules-"));
  const calls = [], sent = [], activities = [];
  let date = localDate(5, 8, 45);
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: +date });
  const observed = [];
  const fake = plugin("script", {
    provides: { [runtimeProviderKey]: "1.0.0", [jobExecutorKey]: "1.0.0", [activityViewKey]: "1.0.0" },
    setup(ctx) {
      ctx.on(traceEvent, e => { observed.push(e); });
      ctx.provide(jobExecutorKey, {
        defaultWorker: "editor", workers: [{ id: "editor", name: "编辑", instructions: "SECRET_ROLE", runtime: "script" }],
        async execute() { assert.fail("Shadow must never dispatch"); },
      });
      ctx.provide(activityViewKey, { list: () => activities });
      ctx.provide(runtimeProviderKey, {
        id: "script", detect: async () => ({ interrupt: false, resume: false }),
        async open(options) {
          const call = { id: "s" + (calls.length + 1), options, closed: false };
          calls.push(call);
          return {
            id: call.id,
            async *send(turn, signal) {
              Object.assign(call, { turn, signal });
              const result = await answer(call);
              yield { type: "usage", usage: { inputTokens: 12 } };
              yield typeof result === "string" ? { type: "completed", finalAnswer: result } : result;
            },
            async close() { call.closed = true; },
          };
        },
      });
    },
  });
  const kernel = new Kernel([corePlugin, assistantPlugin, sqliteStorePlugin, insightPlugin, fake]);
  let dispose, controller;
  const app = {
    calls, sent, activities, observed, rules: [{ ...morning }],
    preferences: () => new Preferences(profile({ id: "store-sqlite", config: { path: join(directory, "test.sqlite") } }), false),
    manager: prefs => management(kernel, prefs, ["script"]),
    get jobs() { return kernel.get(jobStoreKey); },
    get traces() { return kernel.get(traceStoreKey); },
    async restart() {
      await dispose?.();
      await kernel.stop();
      await kernel.start(profile("core", "assistant", "script", "shadow-insights",
        { id: "store-sqlite", config: { path: join(directory, "test.sqlite") } }));
    },
    async start(options = {}, send = async (text, traceId) => sent.push({ text, traceId })) {
      controller = new AbortController();
      dispose = startSchedules(kernel, () => app.rules, send, controller.signal, { now: () => date, ...options });
      await setImmediate();
    },
    async stop() { await dispose(); },
    async abort() { controller.abort(); await setImmediate(); },
    async tick(day, hour, minute, ms = 10_000) {
      date = localDate(day, hour, minute);
      t.mock.timers.tick(ms);
      await setImmediate();
    },
    runJob() {
      const { id } = app.jobs.enqueue("SECRET_GOAL", undefined, undefined, "editor");
      assert.ok(app.jobs.claim(id));
      return id;
    },
  };
  t.after(async () => {
    await dispose?.();
    await kernel.stop();
    await rm(directory, { recursive: true, force: true });
  });
  await app.restart();
  return app;
}

test("weekday reminders use a bounded live snapshot and a separate tool-free, traceable session", async t => {
  const app = await fixture(t);
  for (let i = 0; i < 11; i++) app.runJob();
  app.jobs.finish(app.runJob(), "succeeded", "SECRET_REPORT");
  app.jobs.enqueue("SECRET_QUEUE");
  app.activities.push({ origin: "external", status: "running", runtime: "SECRET_EXTERNAL" });
  let persona = "核实用词，保持简短。";
  await app.start({ shadowPrompt: () => persona });
  await app.tick(4, 9, 0);
  await app.tick(5, 8, 59);
  assert.equal(app.calls.length, 0);
  await app.tick(5, 9, 0);
  await app.tick(5, 9, 0);
  assert.equal(app.sent.length, 1);
  assert.match(app.sent[0].text, /早上好/);
  const { options, turn, id, closed } = app.calls[0];
  assert.equal(options.tools, "none");
  assert.ok(options.instructions.startsWith(persona));
  assert.ok(options.instructions.includes(morning.prompt));
  assert.equal(closed, true);
  const data = JSON.parse(turn.text);
  assert.equal(data.runningJobs, 11);
  assert.equal(data.jobs.length, 10);
  assert.deepEqual(data.jobs[0], { id: "j1", worker: "编辑", minutesSinceCreated: 15 });
  assert.equal(data.local, undefined);
  assert.doesNotMatch(JSON.stringify({ options, turn }), /SECRET/);
  const trace = app.traces.list({ traceId: app.sent[0].traceId });
  const [wake, start, model, end, delivery] = trace;
  assert.deepEqual(trace.map(e => e.operation), [
    "shadow.wake", "runtime.turn", "model", "runtime.turn", "delivery", "delivery", "shadow.wake",
  ]);
  assert.ok(trace.every(e => e.actor === "shadow"));
  assert.deepEqual(app.observed.filter(e => e.traceId === wake.traceId).map(e => e.id), trace.map(e => e.id));
  assert.equal(turn.trace.spanId, start.spanId);
  assert.equal(start.sessionId, id);
  assert.equal(start.parentSpanId, wake.spanId);
  assert.equal(model.usage.inputTokens, 12);
  assert.equal(delivery.causationId, end.id);
  assert.equal(delivery.parentSpanId, wake.spanId);
  assert.equal(trace.at(-1).phase, "completed");
  assert.doesNotMatch(JSON.stringify(trace), /SECRET|轻松|早上好|编辑/);
  persona = "改用轻松的语气。";
  await app.tick(6, 9, 0);
  assert.equal(app.calls.length, 2);
  assert.ok(app.calls[1].options.instructions.startsWith(persona));
  assert.notEqual(app.calls[1].id, id);
});

test("local slots survive SQLite restart, honor edits and pauses, include the end and skip offline intervals", async t => {
  const app = await fixture(t);
  app.rules = [{ ...hourly, days: [7] }];
  app.runJob();
  await app.start();
  await app.tick(4, 9, 0);
  await app.restart();
  await app.start();
  assert.equal(app.sent.length, 1);
  await app.tick(4, 9, 59);
  app.rules[0].enabled = false;
  await app.tick(4, 10, 0);
  Object.assign(app.rules[0], { enabled: true, prompt: "换成正式语气。" });
  await app.tick(4, 10, 1);
  assert.equal(app.sent.length, 1);
  await app.tick(4, 11, 0);
  assert.ok(app.calls[1].options.instructions.includes("换成正式语气"));
  await app.tick(4, 12, 0);
  await app.tick(11, 9, 10);
  app.rules = [];
  await app.tick(11, 10, 0);
  assert.equal(app.sent.length, 2);
  assert.deepEqual(app.traces.list({ openOnly: true }), []);
});

test("an empty snapshot is truthful, external activity is opt-in and Worker observations never double count", async t => {
  const app = await fixture(t);
  app.activities.push(
    { origin: "external", status: "running", runtime: "claude", updatedAt: 555,
      machine: "SECRET_MACHINE", summary: "SECRET_NOTE", workspace: "SECRET_PATH", sessionId: "SECRET_ID" },
    { origin: "external", status: "unknown", runtime: "offline" },
    { origin: "pasa", status: "running", summary: "SECRET_GOAL" },
  );
  await app.start();
  await app.tick(5, 9, 0);
  assert.match(app.sent[0].text, /没有运行中的 Pasa 任务/);
  assert.deepEqual(app.calls, []);
  await app.stop();
  await app.start({ shareActivity: true });
  await app.tick(6, 9, 0);
  const input = app.calls[0].turn.text;
  assert.deepEqual(JSON.parse(input).local, [{ runtime: "claude", updatedAt: 555 }]);
  assert.doesNotMatch(input, /SECRET|offline/);
});

test("timeouts notify once, pause and shutdown interrupt open sessions without stale delivery", async t => {
  const app = await fixture(t, ({ signal }) => new Promise(resolve => {
    signal.addEventListener("abort", () => resolve("过期汇总"), { once: true });
  }));
  app.runJob();
  await app.start({ timeoutMs: 30_000 });
  await app.tick(5, 9, 0);
  await app.tick(5, 9, 0, 30_000);
  assert.match(app.sent[0].text, /超时/);
  assert.equal(app.traces.list().at(-1).phase, "failed");
  await app.tick(6, 9, 0);
  app.rules[0].enabled = false;
  await app.tick(6, 9, 0);
  assert.equal(app.traces.list().at(-1).phase, "cancelled");
  app.rules[0].enabled = true;
  await app.tick(7, 9, 0);
  await app.abort();
  await app.tick(8, 9, 0);
  await app.stop();
  assert.equal(app.calls.length, 3);
  assert.ok(app.calls.every(call => call.closed && call.signal.aborted));
  assert.equal(app.sent.length, 1);
  assert.equal(app.traces.list().at(-1).phase, "interrupted");
  assert.deepEqual(app.traces.list({ openOnly: true }), []);
});

test("failed turns and action blocks yield only safe feedback, never dispatch or re-send a failed delivery", async t => {
  const app = await fixture(t, ({ id }) => {
    if (id === "s1") throw new Error("SECRET_ERROR");
    if (id === "s2") return '<<<PASA_ACTIONS_V2>>>\n{"jobs":[{"goal":"SECRET"}]}\n<<<END_PASA_ACTIONS>>>';
    return { type: "completed", structuredReply: { jobs: [{ goal: "SECRET" }] } };
  });
  app.runJob();
  await app.start();
  for (const day of [5, 6, 7]) await app.tick(day, 9, 0);
  assert.equal(app.sent.length, 3);
  assert.ok(app.sent.every(row => row.text.includes("失败")));
  assert.doesNotMatch(JSON.stringify([app.sent, app.traces.list()]), /SECRET|PASA_ACTIONS/);
  assert.equal(app.jobs.list().length, 1);
  await app.stop();
  let attempts = 0;
  await app.start({}, async () => { attempts++; throw new Error("offline"); });
  await app.tick(8, 9, 0);
  await app.tick(8, 9, 0);
  assert.equal(attempts, 1);
  assert.equal(app.traces.list().at(-2).operation, "delivery");
  assert.equal(app.traces.list().at(-2).phase, "failed");
  assert.deepEqual(app.traces.list({ openOnly: true }), []);
});

test("every PA notification mode and custom heartbeats run on an empty queue, exactly once per slot", async t => {
  const app = await fixture(t);
  const scheduled = [], beats = [];
  const pa = ["auto", "always", "quiet"].map(notification => ({ ...morning, id: notification, notification }));
  app.rules.push(...pa);
  const options = {
    scheduled: async (rule, traceId, signal) => scheduled.push({ rule, traceId, signal }),
    heartbeat: async (rule, traceId, data, signal) => beats.push({ rule, traceId, data, signal }),
  };
  await app.start(options);
  await app.tick(5, 9, 0);
  await app.tick(5, 9, 0);
  await app.restart();
  await app.start(options);
  assert.deepEqual(scheduled.map(call => call.rule), pa);
  assert.equal(beats.length, 1);
  assert.deepEqual(beats[0].rule, morning);
  assert.deepEqual(beats[0].data.jobs, []);
  const calls = [...scheduled, ...beats];
  assert.equal(new Set(calls.map(call => call.traceId)).size, 4);
  assert.ok(calls.every(call => call.signal instanceof AbortSignal && !call.signal.aborted));
  assert.deepEqual(app.calls, []);
  assert.deepEqual(app.sent, []);
  assert.deepEqual(app.observed, []);
});

test("an unbound PA schedule cannot run as a Shadow reminder or be consumed by a legacy host", async t => {
  const app = await fixture(t);
  app.rules = [{ ...morning, notification: "always" }];
  await app.start();
  await app.tick(5, 9, 0);
  await app.restart();
  const calls = [];
  await app.start({ scheduled: async rule => calls.push(rule) });
  assert.deepEqual(calls, app.rules);
  assert.deepEqual(app.sent, []);
});

test("PA and Shadow callbacks receive cancellation on changes or shutdown, never a queue deadline", async t => {
  const app = await fixture(t);
  const signals = [];
  app.rules.push({ ...morning, id: "brief", notification: "auto" });
  const wait = signal => new Promise(resolve => {
    signals.push(signal);
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  await app.start({
    timeoutMs: 100,
    scheduled: (_, __, signal) => wait(signal),
    heartbeat: (_, __, ___, signal) => wait(signal),
  });
  await app.tick(5, 9, 0);
  await app.tick(5, 9, 0);
  assert.deepEqual(signals.map(s => s.aborted), [false, false]);
  app.rules[0].enabled = false;
  app.rules[1].notification = "quiet";
  await app.tick(5, 9, 0);
  assert.deepEqual(signals.map(s => s.aborted), [true, true]);
  await app.tick(6, 9, 0);
  assert.deepEqual(signals.map(s => s.aborted), [true, true, false]);
  await app.abort();
  assert.ok(signals.every(s => s.aborted));
  assert.deepEqual(app.sent, []);
});

test("PA patches and Web edits persist the same rules while onboarding recognizes only Shadow heartbeats", async t => {
  const app = await fixture(t);
  const prefs = app.preferences();
  const manager = app.manager(prefs);
  assert.match(manager.instructions(), /"notification":"auto"/);
  manager.execute({ op: "guide", step: "shadow" });
  const pa = { ...hourly, id: "brief", notification: "auto" };
  assert.match(manager.execute({ op: "schedule", ...pa }), /PA 定时任务.*按需通知/);
  assert.equal(manager.bootstrapStep(), "shadow");
  assert.match(manager.execute({ op: "schedule", id: pa.id, time: "09:20" }), /09:20/);
  assert.deepEqual(app.preferences().active.schedules, [{ ...pa, time: "09:20" }]);
  const one = { ...morning, id: pa.id, notification: "quiet" };
  assert.deepEqual(intervene(prefs, { save: one }).active.schedules, [one]);
  assert.throws(() => intervene(prefs, { id: pa.id, prompt: "partial" }));
  assert.throws(() => intervene(prefs, { save: { ...morning, id: pa.id } }));
  assert.throws(() => intervene(prefs, { save: one, remove: true }));
  assert.match(manager.execute({ op: "schedule", ...morning }), /影子心跳/);
  assert.equal(manager.onboarding(), false);
  assert.deepEqual(app.preferences().active.schedules, [one, morning]);
  assert.match(manager.execute({ op: "schedule", id: pa.id, notification: "always" }), /必须通知/);
  assert.throws(() => manager.execute({ op: "schedule", id: morning.id, notification: "auto" }));
  assert.deepEqual(intervene(prefs, { id: pa.id, enabled: false }).active.schedules[0],
    { ...one, enabled: false, notification: "always" });
  assert.deepEqual(intervene(prefs, { id: pa.id, remove: true }).active.schedules, [morning]);
});
