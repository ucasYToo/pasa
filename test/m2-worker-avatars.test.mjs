import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentInstructions, assistantKey, assistantPlugin, corePlugin } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobExecutorKey, jobStoreKey, runtimeProviderKey } from "@pasa/types";
import { management } from "../packages/cli/dist/management.js";
import { configurationSkill } from "../packages/cli/dist/configure.js";
import { avatars, Preferences } from "../packages/cli/dist/settings.js";
import { paJobs, plugin, profile, userMessage } from "./fixtures.mjs";

const member = id => ({ id, name: id, runtime: "inherit", cwd: "", instructions: "校对", timeoutMs: 0 });
async function template(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-avatars-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return profile("runtime-script", "core", "assistant",
    { id: "store-sqlite", config: { path: join(dir, "test.sqlite") } },
    { id: "executor-workers", config: { workers: [member("writer"), member("reader")], defaultWorker: "writer" } });
}

test("PA, Shadow and Workers independently save only preset avatars and need no reload", async t => {
  const source = await template(t);
  const prefs = new Preferences(source, true);
  const before = prefs.build();
  const draft = prefs.read().settings;
  assert.ok(draft.workers.every(w => !("avatar" in w)));
  for (const [index, avatar] of avatars.entries()) {
    draft.pa.avatar = avatars[(index + 1) % avatars.length];
    draft.shadow.avatar = avatars[(index + 2) % avatars.length];
    draft.workers[0].avatar = avatar;
    const saved = prefs.save(draft);
    assert.equal(saved.pending, false);
    assert.deepEqual(saved.active, draft);
    assert.deepEqual(new Preferences(source, true).active, draft);
    assert.deepEqual(prefs.build(), before);
  }
  const prior = prefs.read();
  for (const role of [draft.pa, draft.shadow, draft.workers[0]]) {
    const previous = role.avatar;
    for (const bad of [null, 1, false, [], {}, "", "ORBIT", "https://example.org/icon.png", "../icon.svg"]) {
      role.avatar = bad;
      assert.throws(() => prefs.save(draft), /头像/);
    }
    role.avatar = previous;
  }
  assert.deepEqual(prefs.read(), prior);
  assert.deepEqual(JSON.parse(await readFile(prefs.file, "utf8")), prior.settings);
});

test("legacy saves keep PA and Shadow avatars while pending runtime and monitoring changes stay inactive", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-role-avatars-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const source = profile("runtime-fake-echo", "assistant", "core", "executor-local",
    { id: "store-sqlite", config: { path: join(cwd, "test.sqlite") } });
  const prefs = new Preferences(source, true);
  const before = prefs.build();
  const legacy = prefs.read().settings;
  legacy.pa.runtime = "codex";
  legacy.shadow.shareActivity = true;
  assert.equal(prefs.save(legacy).pending, true);
  const draft = prefs.read().settings;
  draft.pa.avatar = "bee";
  draft.shadow.avatar = "jelly";
  const saved = prefs.save(draft);
  assert.equal(saved.pending, true);
  assert.deepEqual(saved.active.pa, { ...prefs.base.pa, avatar: "bee" });
  assert.deepEqual(saved.active.shadow, { ...prefs.base.shadow, avatar: "jelly" });
  assert.deepEqual(prefs.save(legacy).settings, draft);
  assert.deepEqual(prefs.build(), before);
  assert.deepEqual(new Preferences(source, true).active, draft);
});

test("the General assistant keeps its identity after renaming, changing defaults and restarting", async t => {
  const source = await template(t);
  const team = source.plugins.find(p => p.id === "executor-workers").config;
  team.workers.unshift({ ...member("general"), name: "通用助手" });
  team.defaultWorker = "general";
  const prefs = new Preferences(source, true);
  const draft = prefs.read().settings;
  draft.defaultWorker = "writer";
  Object.assign(draft.workers[0], { name: "助理", avatar: "bee" });
  prefs.save(draft);
  const restarted = new Preferences(source, true);
  assert.equal(restarted.read().generalAssistantId, "general");
  assert.deepEqual(restarted.active, draft);
  const prior = restarted.read();
  assert.throws(() => restarted.save({ ...draft, workers: draft.workers.slice(1) }), /通用助手/);
  assert.throws(() => restarted.update("workers", [member("other"), ...draft.workers.slice(1)]), /通用助手/);
  assert.deepEqual(restarted.read(), prior);
  assert.deepEqual(JSON.parse(await readFile(restarted.file, "utf8")), draft);
  assert.equal(restarted.save({ ...draft, workers: draft.workers.slice(0, 2) }).settings.workers.length, 2);
});

test("older Web drafts keep saved avatars by ID without activating pending Worker capabilities", async t => {
  const source = await template(t);
  const prefs = new Preferences(source, true);
  const draft = prefs.read().settings;
  draft.workers[0].avatar = "fox";
  draft.workers[1].avatar = "pixel";
  prefs.save(draft);
  const legacy = { ...draft, workers: [
    { ...member("reader"), runtime: "codex", webSearch: true }, member("new"), member("writer"),
  ] };
  const saved = prefs.save(legacy);
  assert.equal(saved.pending, true);
  assert.deepEqual(saved.settings.workers.map(w => w.avatar), ["pixel", undefined, "fox"]);
  assert.deepEqual(saved.active.workers, draft.workers);
  assert.deepEqual(prefs.build().plugins.find(p => p.id === "executor-workers").config.workers,
    [member("writer"), member("reader")]);
  assert.deepEqual(new Preferences(source, true).active, saved.settings);
});

test("PA role edits retain the avatar and a restarted Worker continues its original session", async t => {
  const source = await template(t);
  const turns = [];
  const session = (id, options) => ({
    id,
    async *send(turn) {
      const actor = turn.trace.actor;
      turns.push({ actor, id, options, text: turn.text });
      const request = userMessage(turn.text);
      if (actor === "pa" && request === "assign") yield paJobs([{ id: 1, goal: "first" }]);
      else if (actor === "pa" && request === "continue") yield paJobs([{ id: 2, goal: "second", continueFrom: 1 }]);
      else if (actor === "pa" && request === "edit") yield { type: "completed", structuredReply: {
        version: 2, text: "更新", manage: { op: "worker", id: "writer", name: "编辑", instructions: "润色" },
      } };
      else yield { type: "completed", finalAnswer: "done" };
    },
    async close() {},
  });
  const runtime = plugin("runtime-script", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "script", resumeScope: "local", detect: async () => ({ resume: true, interrupt: false }),
        open: async options => session("session-" + turns.length, options),
        resume: async (id, options) => session(id, options),
      });
    },
  });
  const kernel = new Kernel([runtime, corePlugin, assistantPlugin, sqliteStorePlugin, workersPlugin]);
  t.after(() => kernel.stop());
  async function start() {
    const prefs = new Preferences(source, false);
    const { activePlugins } = await kernel.start(profile(...prefs.build().plugins.filter(p => p.id !== "shadow-insights")));
    const pa = kernel.get(assistantKey);
    pa.start({ manage: management(kernel, prefs, activePlugins), send() {}, onError: assert.fail });
    return { pa, prefs, jobs: kernel.get(jobStoreKey) };
  }
  const { pa, prefs, jobs } = await start();
  await pa.chat("assign");
  await pa.idle();
  const first = jobs.get("j1");
  const draft = prefs.read().settings;
  draft.workers[0].avatar = "sprout";
  prefs.save(draft);
  await pa.chat("edit");
  assert.equal(turns[0].options.instructions, turns.at(-1).options.instructions);
  assert.equal(prefs.active.workers[0].instructions, "润色");
  assert.equal(prefs.active.workers[0].avatar, "sprout");
  await kernel.stop();
  const restarted = await start();
  assert.equal(restarted.prefs.active.workers[0].avatar, "sprout");
  await restarted.pa.chat("continue");
  await restarted.pa.idle();
  const next = restarted.jobs.get("j2");
  assert.equal(next.status, "succeeded");
  assert.equal(next.sessionId, first.sessionId);
  assert.equal(next.sessionScope, first.sessionScope);
  const initial = turns.find(turn => turn.actor === "worker").options.instructions;
  assert.match(initial, /^# Pasa · Worker .*AGENTS\.md/);
  const previous = agentInstructions("worker", "校对");
  assert.ok(initial.endsWith(previous));
  const guide = initial.slice(0, -previous.length);
  assert.equal(turns.at(-1).options.instructions, guide + agentInstructions("worker", "润色"));
  // The PA now knows the static palette. A saved choice must never become
  // runtime context, or affect a Worker's session identity.
  assert.ok(turns[0].options.instructions.includes(configurationSkill));
  const withoutCatalog = turns.map(turn => turn.actor !== "pa" ? turn : {
    ...turn, options: { ...turn.options, instructions: turn.options.instructions.replace(configurationSkill, "") },
  });
  assert.doesNotMatch(JSON.stringify([withoutCatalog, kernel.get(jobExecutorKey).workers]), /avatar|sprout/);
});
