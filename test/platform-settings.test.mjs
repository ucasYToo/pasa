import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultIm } from "@pasa/channels-im";
import { sessionServiceKey } from "@pasa/core";
import { localHooksKey } from "@pasa/observer-hooks";
import { debugStoreKey, jobExecutorKey } from "@pasa/types";
import { platformSettings } from "../packages/cli/dist/platform-settings.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { profile } from "./fixtures.mjs";

function preferences() {
  return new Preferences(profile(
    { id: "store-sqlite", config: { path: ":memory:" } },
    { id: "runtime-codex", config: { command: "/private/launcher", token: "private-token" } },
    { id: "assistant", config: { paSelection: { model: "demo", effort: "high" }, shadowPrompt: "private-shadow" } },
    "executor-local",
  ), true);
}

test("Shadow sees effective model inheritance and fresh changes without activating a pending draft", () => {
  const prefs = preferences();
  const services = new Map([[sessionServiceKey, { runtimeId: "codex" }]]);
  const current = () => platformSettings(services, prefs, ["core"]);
  const first = current();
  assert.equal(first.shadow.runtime, "codex");
  assert.equal(first.shadow.model, "demo");
  assert.equal(first.shadow.effort, "high");
  assert.equal(first.workers[0].model, "demo");
  assert.ok(first.shadow.customPrompt);
  assert.equal("debug" in first, false);
  prefs.save({ ...prefs.active, shadow: { ...prefs.active.shadow, model: "new-model", dailyBudget: 9 } });
  assert.deepEqual(current(), { ...first, pending: true });
  prefs.activate();
  const next = current();
  assert.equal(next.shadow.model, "new-model");
  assert.equal(next.shadow.effort, undefined);
  assert.equal(next.shadow.dailyBudget, 9);
  assert.equal(next.pending, false);
  prefs.update("schedules", [{ id: "patrol", enabled: true, days: [1, 2], time: "09:00",
    intervalMinutes: 30, until: "17:00", prompt: "private-reminder" }]);
  assert.deepEqual(current().schedules, [{ id: "patrol", kind: "heartbeat", enabled: true,
    days: [1, 2], time: "09:00", intervalMinutes: 30, until: "17:00" }]);
  assert.deepEqual(first.schedules, []);
});

test("Shadow can count shared and isolated links, inspect hooks and capabilities without receiving private data", () => {
  const prefs = preferences();
  const wechat = id => ({ ...defaultIm, channel: "wechat", accountId: id + "@im.bot", ownerId: id + "@im.wechat" });
  const rule = { id: "digest", days: [2], enabled: true, time: "10:30", prompt: "private-task", notification: "quiet" };
  prefs.save({ ...prefs.active, paPrompt: "private-role", shadowRuntime: "claude", im: wechat("private-main"),
    workers: [{ ...prefs.active.workers[0], name: "private-name", instructions: "private-worker" }],
    connections: ["private-first", "private-second"].map((id, i) => ({ id, label: id, isolated: i === 1, im: wechat(id) })),
    schedules: [{ ...rule, recipients: ["private-first"] }], notifyId: "private-first",
  });
  prefs.activate();
  const hook = { runtime: "claude", enabled: true, registered: true, listening: true, supported: true };
  const services = new Map([
    [sessionServiceKey, { runtimeId: "codex", cwd: "/private/code" }],
    [localHooksKey, { snapshot: () => [{ ...hook, paths: ["/private/source"], workspace: "/private/data" }] }],
    [jobExecutorKey, { concurrency: 3, workers: [{ id: "default", capabilities: ["web.search"], instructions: "private-role" }] }],
    [debugStoreKey, { enabled: true, persistent: true, inspect: "private-trace" }],
  ]);
  const host = { autostart: { snapshot: () => ({ enabled: false, supported: true, file: "/private/startup" }) } };
  const state = platformSettings(services, prefs, ["core"], host);
  assert.deepEqual(state.channels, { shared: { wechat: 2 }, isolated: { wechat: 1 }, defaultNotification: "wechat" });
  assert.equal(state.shadow.runtime, "claude");
  assert.equal(state.shadow.model, undefined);
  assert.equal(state.schedules[0].kind, "pa");
  assert.equal(state.schedules[0].notification, "quiet");
  assert.deepEqual(state.workers[0].capabilities, ["web.search"]);
  assert.equal(state.workerConcurrency, 3);
  assert.deepEqual(state.observation, [hook]);
  assert.deepEqual(state.autostart, { enabled: false, supported: true });
  assert.deepEqual(state.debug, { enabled: true, persistent: true });
  assert.doesNotMatch(JSON.stringify(state), /private|@im\./);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
});
