import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assistantKey, sessionServiceKey } from "@pasa/core";
import { workerRolesKey, workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { conversationStoreKey, jobExecutorKey, traceStoreKey } from "@pasa/types";
import { management } from "../packages/cli/dist/management.js";
import { platformSettings } from "../packages/cli/dist/platform-settings.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { plugin, profile } from "./fixtures.mjs";

function preferences(path = ":memory:") {
  return new Preferences(profile({ id: "store-sqlite", config: { path } }), true);
}

function controls(prefs, extra = [], host = {}) {
  const services = new Map([
    [sessionServiceKey, { runtimeId: "test" }],
    [traceStoreKey, { list: () => [] }],
    [conversationStoreKey, new Map()],
    ...extra,
  ]);
  const pa = management(services, prefs, [], undefined, host);
  return {
    pa,
    change: patch => pa.execute({ op: "dailyMemory", ...patch }),
    snapshot: () => platformSettings(services, prefs, []),
  };
}

test("PA and Web edit the live memory time and instructions independently without applying an unrelated draft", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-daily-settings-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, "local.sqlite");
  const prefs = preferences(path);
  const { pa, change, snapshot } = controls(prefs);
  assert.deepEqual(prefs.active.dailyMemory, { time: "03:00", prompt: "" });
  assert.match(pa.instructions(), /"op":"dailyMemory"/);
  const prompt = "PRIVATE_DAILY_ONLY";
  const { dailyMemory, ...form } = prefs.read().settings;
  const receipt = change({ prompt });
  assert.match(receipt, /已生效.*03:00.*自定义/);
  const result = prefs.save({ ...form, shadowPrompt: "Pending", dailyMemory: { time: "23:59" } });
  assert.equal(result.pending, true);
  assert.deepEqual(result.active.dailyMemory, { time: "23:59", prompt });
  assert.deepEqual(result.settings.dailyMemory, result.active.dailyMemory);
  assert.equal(prefs.active.shadowPrompt, "");
  assert.match(change({ time: "00:00", lang: "en" }), /Active.*00:00.*custom/);
  assert.deepEqual(snapshot().dailyMemory, { time: "00:00", customPrompt: true });
  assert.equal(prefs.active.shadowPrompt, "");
  assert.equal(prefs.read().settings.shadowPrompt, "Pending");
  assert.equal(prefs.read().pending, true);
  const status = pa.execute({ op: "status", lang: "en" });
  assert.match(status, /Daily memory.*00:00.*custom/);
  assert.doesNotMatch(JSON.stringify([receipt, status, pa.instructions(), snapshot(), prefs.build()]), /PRIVATE_DAILY_ONLY/);
  assert.deepEqual(prefs.active.schedules, []);
  const restarted = preferences(path);
  assert.deepEqual(restarted.active.dailyMemory, { time: "00:00", prompt });
  assert.match(controls(restarted).change({ prompt: "" }), /00:00.*默认/);
  assert.deepEqual(preferences(path).active.dailyMemory, { time: "00:00", prompt: "" });
});

test("Web daily changes are live, survive older forms and use the same validation as PA", () => {
  const prefs = preferences();
  const { change, snapshot } = controls(prefs);
  const { dailyMemory, ...form } = prefs.read().settings;
  const result = prefs.save({ ...form, dailyMemory: { time: "01:15" } });
  assert.equal(result.pending, false);
  assert.deepEqual(result.active.dailyMemory, { time: "01:15", prompt: "" });
  change({ prompt: "x".repeat(4000) });
  assert.deepEqual(prefs.save(form).active.dailyMemory, { time: "01:15", prompt: "x".repeat(4000) });
  assert.deepEqual(snapshot().dailyMemory, { time: "01:15", customPrompt: true });
  const before = prefs.read();
  for (const dailyMemory of [
    { time: "3:00" }, { time: "24:00" }, { time: "07:60" }, { time: null }, { time: ["12:00"] },
    { prompt: "x".repeat(4001) }, { prompt: "foo\0bar" }, { prompt: false }, { enabled: true },
  ]) {
    assert.throws(() => prefs.save({ ...form, dailyMemory }), TypeError);
    assert.throws(() => change(dailyMemory), TypeError);
  }
  assert.throws(() => change({}), TypeError);
  assert.deepEqual(prefs.read(), before);
});

const member = id => ({ id, name: id, runtime: "inherit", cwd: "", instructions: "Review drafts", timeoutMs: 0 });
const search = { ...member("search"), runtime: "codex", webSearch: true };

test("Worker review toggles apply by ID without reloading, losing a draft or changing the active role", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-worker-settings-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const source = profile({ id: "store-sqlite", config: { path: join(dir, "local.sqlite") } },
    { id: "executor-workers", config: { workers: [member("reader"), member("editor"), search], defaultWorker: "reader" } });
  const prefs = new Preferences(source, true);
  const { pa, snapshot } = controls(prefs, [], { reload: assert.fail });
  assert.deepEqual(snapshot().workers.map(w => w.memoryReview), [true, true, false]);
  assert.match(pa.instructions(), /"memoryReview":false/);
  const legacy = prefs.read().settings;
  const form = prefs.read().settings;
  form.workers[0].memoryReview = false;
  assert.equal(prefs.save(form).pending, false);
  form.workers[0].avatar = "fox";
  assert.equal(prefs.save(form).pending, false);
  const switched = prefs.save({ ...legacy, workers: [member("editor"), { ...member("reader"), name: "Pending" }, search] });
  assert.equal(switched.pending, true);
  assert.deepEqual(switched.active.workers[0], { ...member("reader"), avatar: "fox", memoryReview: false });
  assert.equal(switched.settings.workers[1].memoryReview, false);
  const patch = memoryReview => pa.execute({ op: "configure", target: "worker:reader", changes: { memoryReview }, lang: "en" });
  assert.match(patch(true), /Active.*reader.*Memory review on/);
  assert.equal(prefs.active.workers[0].name, "reader");
  assert.equal(prefs.read().settings.workers[1].name, "Pending");
  assert.equal(prefs.read().pending, true);
  assert.match(pa.execute({ op: "worker", id: "reader", memoryReview: false }), /已生效.*记忆整理 关/);
  assert.match(pa.execute({ op: "status" }), /reader.*记忆整理 关/);
  assert.match(pa.execute({ op: "worker", id: "search", memoryReview: true }), /始终不参与/);
  assert.deepEqual(snapshot().workers.map(w => w.memoryReview), [false, true, false]);
  const before = prefs.read();
  for (const invalid of [null, "false", 0, [], {}]) {
    assert.throws(() => patch(invalid), TypeError);
    assert.throws(() => prefs.save({ ...form, workers: [{ ...member("reader"), memoryReview: invalid }] }), TypeError);
  }
  assert.deepEqual(prefs.read(), before);
  const restarted = new Preferences(source, true);
  assert.deepEqual(restarted.active, before.settings);
  assert.equal(restarted.active.workers[1].memoryReview, false);
});

test("PA creates an opted-out member and later role edits keep the choice", () => {
  const prefs = preferences();
  const { pa } = controls(prefs, [[workerRolesKey, { set() {} }]]);
  const action = { op: "worker", id: "editor", name: "Editor", instructions: "Review", lang: "en" };
  assert.match(pa.execute({ ...action, memoryReview: false }), /Created.*Memory review off/);
  pa.execute({ ...action, instructions: "Proofread" });
  assert.equal(prefs.active.workers.at(-1).memoryReview, false);
  assert.equal(prefs.active.workers.at(-1).instructions, "Proofread");
  assert.equal(prefs.read().pending, false);
});

test("standalone Worker plugin exposes opt-outs and excludes public search from review", async t => {
  const sessions = plugin("script", {
    provides: { [sessionServiceKey]: "1.1.0" },
    setup(ctx) { ctx.provide(sessionServiceKey, { runtimeId: "script" }); },
  });
  const kernel = new Kernel([sessions, workersPlugin]);
  t.after(() => kernel.stop());
  const workers = [member("reader"), { ...member("editor"), memoryReview: false }, { ...search, memoryReview: true }];
  await kernel.start(profile("script", { id: "executor-workers", config: { workers, defaultWorker: "reader" } }));
  assert.deepEqual(kernel.get(jobExecutorKey).workers.map(w => w.memoryReview), [undefined, false, false]);
});

test("review now is a user-only action with a scheduling receipt, then status reads the real outcome", () => {
  const prefs = preferences();
  const state = { status: "running", traceId: "review", reviewed: 0, failed: 0 };
  let calls = 0;
  const assistant = { reviewMemory: () => { calls++; return state; }, memoryReviewStatus: () => state };
  const { pa } = controls(prefs, [[assistantKey, assistant]], { fromUser: trace => trace === "user" });
  const action = { op: "reviewMemory", lang: "en" };
  assert.match(pa.instructions(), /"op":"reviewMemory"/);
  assert.throws(() => pa.execute(action, "reminder"), TypeError);
  assert.throws(() => pa.execute({ ...action, id: "editor" }, "user"), TypeError);
  const receipt = pa.execute(action, "user");
  assert.match(receipt, /scheduled/);
  assert.doesNotMatch(receipt, /complete/i);
  assert.match(pa.execute({ op: "status" }, "user"), /进行中/);
  Object.assign(state, { status: "partial", reviewed: 2, failed: 1 });
  assert.match(pa.execute({ op: "status", lang: "en" }, "user"), /partially completed.*2 reviewed.*1 failed/);
  for (const unavailable of [controls(prefs).pa,
    controls(prefs, [[assistantKey, assistant], [sessionServiceKey, { runtimeId: "fake-custom" }]]).pa]) {
    assert.doesNotMatch(unavailable.instructions(), /"op":"reviewMemory"/);
    assert.throws(() => unavailable.execute(action), TypeError);
  }
  assert.equal(calls, 1);
});
