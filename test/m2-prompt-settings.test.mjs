import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { webConsoleKey, webPlugin } from "@pasa/channel-web";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { Preferences } from "../packages/cli/dist/settings.js";
import { profile } from "./fixtures.mjs";

const worker = (id, instructions) => ({ id, name: id, runtime: "inherit", cwd: "", instructions, timeoutMs: 0 });
const template = (path = ":memory:", prompts = {}) => profile(
  { id: "assistant", config: { ...prompts, timeoutMs: 18000 } },
  { id: "store-sqlite", config: { path } },
  { id: "executor-workers", config: {
    workers: [worker("writer", "润色"), worker("reader", "校对")], defaultWorker: "writer",
  } },
  "runtime-fake-echo", "core",
);
const config = (prefs, id = "assistant") => prefs.build().plugins.find(p => p.id === id).config;
const prompts = { paPrompt: "先给结论", shadowPrompt: "核对来源" };
const defaults = {
  pa: prompts.paPrompt, shadow: prompts.shadowPrompt,
  workers: [{ id: "writer", instructions: "润色" }, { id: "reader", instructions: "校对" }],
};

test("empty prompts preserve built-in defaults without adding optional fields to a legacy plugin config", () => {
  const prefs = new Preferences(template(), true);
  const { settings, promptDefaults } = prefs.read();
  assert.equal(settings.paPrompt, "");
  assert.equal(settings.shadowPrompt, "");
  assert.deepEqual(promptDefaults, { ...defaults, pa: "", shadow: "" });
  assert.ok(!("paPrompt" in config(prefs)));
  assert.ok(!("shadowPrompt" in config(prefs)));
  const draft = prefs.read().settings;
  draft.paPrompt = "简洁";
  draft.shadowPrompt = "  ";
  draft.workers[0].instructions = "细读";
  assert.ok(prefs.save(draft).pending);
  assert.deepEqual(prefs.read().promptDefaults, promptDefaults);
  assert.ok(!("paPrompt" in config(prefs)));
  prefs.activate();
  assert.equal(config(prefs).paPrompt, "简洁");
  assert.ok(!("shadowPrompt" in config(prefs)));
  prefs.save(settings);
  prefs.activate();
  assert.ok(!("paPrompt" in config(prefs)));
});

test("legacy sidecar inherits template prompts, old saves retain drafts, and activation can roll back", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-prompts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = template(join(dir, "test.sqlite"), prompts);
  const original = structuredClone(source);
  const initial = new Preferences(source, true);
  const { paPrompt, shadowPrompt, ...legacy } = initial.read().settings;
  assert.deepEqual({ paPrompt, shadowPrompt }, prompts);
  legacy.defaultWorker = "reader";
  await writeFile(initial.file, JSON.stringify(legacy));
  const prefs = new Preferences(source, true);
  assert.equal(prefs.read().active.defaultWorker, "reader");
  assert.deepEqual(prefs.read().promptDefaults, defaults);
  assert.equal(config(prefs).paPrompt, prompts.paPrompt);
  assert.equal(config(prefs).shadowPrompt, prompts.shadowPrompt);

  const draft = { ...legacy, paPrompt: "  简短\n保留段落  ", shadowPrompt: "",
    workers: [worker("reader", "逐条复核")] };
  const previous = prefs.save(draft).active;
  assert.equal(config(prefs).paPrompt, prompts.paPrompt);
  const oldSave = prefs.save({ ...legacy, workers: draft.workers });
  assert.ok(oldSave.pending);
  assert.deepEqual(oldSave.settings, draft);
  assert.deepEqual(JSON.parse(await readFile(prefs.file, "utf8")), draft);
  prefs.activate();
  assert.equal(config(prefs).paPrompt, draft.paPrompt);
  assert.equal(config(prefs).shadowPrompt, "");
  assert.equal(config(prefs).timeoutMs, 18000);
  assert.deepEqual(config(prefs, "executor-workers").workers, draft.workers);
  assert.deepEqual(prefs.read().promptDefaults, defaults);
  prefs.rollback(previous);
  assert.equal(config(prefs).paPrompt, prompts.paPrompt);
  assert.equal(config(prefs).shadowPrompt, prompts.shadowPrompt);
  assert.ok(prefs.read().pending);
  const restarted = new Preferences(source, true);
  assert.deepEqual(restarted.read().active, draft);
  assert.deepEqual(restarted.read().promptDefaults, defaults);
  assert.equal(config(restarted).shadowPrompt, "");
  assert.deepEqual(source, original);
});

test("PA, Shadow and Worker share the 16000 UTF-16 code unit limit and reject NUL and non-text", () => {
  const prefs = new Preferences(template(), true);
  const { settings } = prefs.read();
  const full = "🌱".repeat(8000);
  const valid = { ...settings, paPrompt: full, shadowPrompt: full, workers: [worker("writer", full)] };
  prefs.save(valid);
  for (const bad of [full + "a", "禁\0止", null, false, 42, ["wrong"]]) {
    assert.throws(() => prefs.save({ ...valid, paPrompt: bad }), /PA.*16000/);
    assert.throws(() => prefs.save({ ...valid, shadowPrompt: bad }), /Shadow.*16000/);
    assert.throws(() => prefs.save({ ...valid, workers: [worker("writer", bad)] }), /Worker.*16000/);
    assert.throws(() => new Preferences(template(":memory:", { paPrompt: bad }), true), /PA/);
  }
  assert.deepEqual(prefs.read().settings, valid);
  assert.deepEqual(prefs.read().active, settings);
});

test("only settings POST accepts a multi-member body up to 1 MiB in UTF-8", async t => {
  const kernel = new Kernel([webPlugin, sqliteStorePlugin]);
  await kernel.start(profile({ id: "store-sqlite", config: { path: ":memory:" } },
    { id: "channel-web", config: { port: 0 } }));
  t.after(() => kernel.stop());
  const prefs = new Preferences(template(), true);
  const url = await kernel.get(webConsoleKey).start(() => ({}), prefs);
  const post = (path, body) => fetch(url + path, {
    method: "POST", headers: { "content-type": "application/json" }, body,
  });
  const full = "语".repeat(16000);
  const settings = { ...prefs.read().settings, paPrompt: full, shadowPrompt: full,
    workers: [worker("writer", full), worker("reader", full)] };
  const json = JSON.stringify(settings);
  const exact = json + " ".repeat(1024 * 1024 - Buffer.byteLength(json));
  const saved = await post("/api/settings", exact);
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).settings, settings);
  assert.equal((await post("/api/settings", exact + " ")).status, 400);
  const chat = JSON.stringify({ id: "msg", text: "hello" });
  assert.equal((await post("/api/messages", chat.padEnd(64001))).status, 400);
});

test("live role edits do not activate a pending Web draft or redirect reminders to a new IM owner", () => {
  const prefs = new Preferences(template(), true);
  const schedule = { id: "daily", enabled: true, time: "10:00", days: [1, 2, 3], prompt: "请汇总在办任务" };
  prefs.update("schedules", [schedule]);
  const draft = prefs.read().settings;
  draft.paPrompt = "等待重载的指令";
  prefs.save(draft);
  prefs.update("shadowPrompt", "核对时间");
  assert.equal(prefs.active.paPrompt, "");
  assert.equal(prefs.active.shadowPrompt, "核对时间");
  assert.throws(() => prefs.update("paPrompt", "覆盖另一页"), /重载/);
  const current = prefs.read().settings;
  assert.equal(current.paPrompt, draft.paPrompt);
  const im = { ...current.im, channel: "telegram", accountId: "12345", ownerId: "45678" };
  const { settings, active } = prefs.save({ ...current, im });
  assert.deepEqual(settings.schedules, [{ ...schedule, enabled: false }]);
  assert.deepEqual(active.schedules, [schedule]);
  assert.throws(() => prefs.update("schedules", []), /重载/);
});
