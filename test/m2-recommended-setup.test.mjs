import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { cats, themes } from "@pasa/channel-web";
import { configure, configurationSkill } from "../packages/cli/dist/configure.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { profile } from "./fixtures.mjs";
import { launch, mockClaude } from "./web-host.mjs";

const script = String.raw`
const actions = {
  "What do you suggest?": { op: "recommend" },
  "Apply the recommended setup.": { op: "setup" },
  "Use Skippy the ninja for Pasa.": { op: "configure", target: "pa", changes: { avatar: "ninja_skippy" } },
  "Use Rollie the researcher for Shadow.": { op: "configure", target: "shadow", changes: { avatar: "researcher_rollie" } },
  "Give the reviewer Snoozy in the Student outfit.": { op: "configure", target: "worker:reviewer", changes: { avatar: "student_snoozy" } },
  "Make the reviewer my default.": { op: "configure", target: "defaults", changes: { defaultWorker: "reviewer" } },
  "Ask Shadow every weekday at nine.": { op: "schedule", id: "brief", days: [1,2,3,4,5], time: "09:00", prompt: "Summarize active jobs" },
  "Turn on debug.": { op: "debug", enabled: true },
  "Turn off debug.": { op: "debug", enabled: false },
  "Start at login.": { op: "autostart", enabled: true },
  "Disable login startup.": { op: "autostart", enabled: false },
  "Watch the changelog.": { op: "watch", file: "release.md", keyword: "stable" },
  "Pause that watch.": { op: "watch", id: "g1", enabled: false },
  "Call me Sam.": { op: "remember", key: "name", value: "Sam" },
  "Forget that name.": { op: "forget", key: "name" },
  "Settings?": { op: "status" },
};
const data = input.startsWith("{") ? JSON.parse(input) : {};
const change = actions[userText];
const avatar = change?.changes?.avatar;
let result = data.request ? '{"note":""}' : "Welcome!";
if (change && (!avatar || system.includes("=" + avatar))
    && system.includes('"op":"setup"') && system.includes('"op":"configure"') && get("--tools") === "") {
  result = "Model claimed success.\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({manage: {...change, lang: "en"}}) + "\n<<<END_PASA_ACTIONS>>>";
}`;

test("the next PA turn can delegate to a newly created Worker with only the live message header", async t => {
  const cwd = await mockClaude(t, script + String.raw`
if (userText === "Have Reviewer check the announcement.") {
  const roster = JSON.parse(input.match(/^本轮可用 Worker.*?：([^\n]+)$/m)?.[1] || "[]");
  const reviewer = roster.find(w => w.name === "Reviewer");
  if (reviewer) result = "On it.\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({
    jobs: [{ id: 1, workerId: reviewer.id, goal: "Check the announcement." }]
  }) + "\n<<<END_PASA_ACTIONS>>>";
}`);
  const app = await launch(cwd, t.signal);
  try {
    await say(app, "preview", "What do you suggest?");
    await say(app, "create", "Apply the recommended setup.");
    const before = await app.api("state");
    assert.equal(before.jobs.length, 0);
    assert.equal(await say(app, "dispatch", "Have Reviewer check the announcement."), "On it.");
    const after = await app.api("state");
    assert.equal(after.jobs.length, 1);
    assert.equal(after.jobs[0].workerId, "reviewer");
    assert.equal(after.session.runtimeSessionId, before.session.runtimeSessionId);
  } finally { await app.stop(); }
});

async function say(app, id, text) {
  await app.api("messages", { id, text }, 202);
  const answer = s => s.messages.find(m => m.role === "pa" && m.replyTo === id && m.status !== "pending");
  const response = answer(await app.state(answer));
  assert.equal(response.status, "sent", response.text);
  assert.doesNotMatch(response.text, /PASA_ACTIONS|Model claimed|Welcome!|\p{Script=Han}/u);
  return response.text;
}

test("first conversation previews the setup, keeps the team, applies the requested changes and resumes without onboarding", async t => {
  const cwd = await mockClaude(t, script);
  let app = await launch(cwd, t.signal);
  try {
    const start = await app.api("settings");
    assert.match(await say(app, "preview", "What do you suggest?"), /recommend adding/);
    assert.equal((await app.api("state")).bootstrapWorkerId, undefined);
    assert.deepEqual(await app.api("settings"), start);
    assert.match(await say(app, "setup", "Apply the recommended setup."), /Created Worker Reviewer.*first task.*Shadow/s);
    const ready = await app.api("state");
    assert.equal(ready.bootstrapWorkerId, "reviewer");
    assert.equal(ready.jobs.length, 0);
    assert.match(await say(app, "again", "Apply the recommended setup."), /already/);
    const { active } = await app.api("settings");
    assert.equal(active.workers.length, 2);
    assert.deepEqual(active.workers[0], start.active.workers[0]);
    assert.equal(active.defaultWorker, start.active.defaultWorker);
    assert.equal(active.workers[1].avatar, "owl");
    assert.equal(active.workers[1].runtime, "inherit");
    assert.deepEqual(active.schedules, []);
    assert.match(await say(app, "pa-face", "Use Skippy the ninja for Pasa."),
      /Active · PA · Avatar Skippy · Ninja \[ninja_skippy\]/);
    assert.match(await say(app, "shadow-face", "Use Rollie the researcher for Shadow."),
      /Active · Shadow · Avatar Rollie · Researcher \[researcher_rollie\]/);
    assert.match(await say(app, "face", "Give the reviewer Snoozy in the Student outfit."),
      /Active.*Avatar Snoozy · Student \[student_snoozy\]/);
    assert.match(await say(app, "heartbeat", "Ask Shadow every weekday at nine."), /09:00.*Shadow heartbeat/);
    assert.equal((await app.api("state")).bootstrap, false);
    assert.equal((await app.api("state")).bootstrapWorkerId, undefined);
    assert.match(await say(app, "on", "Turn on debug."), /enabled/);
    assert.match(await say(app, "off", "Turn off debug."), /disabled/);
    assert.match(await say(app, "assign", "Make the reviewer my default."), /Saved.*Reload.*reviewer/);
    for (let i = 0; i < 100; ++i) {
      await delay(70);
      const snapshot = await app.api("settings").catch(() => null);
      if (snapshot && !snapshot.pending && snapshot.active.defaultWorker === "reviewer") break;
    }
    const settings = await app.api("settings");
    assert.equal(settings.pending, false);
    assert.equal(settings.active.defaultWorker, "reviewer");
    const after = await app.api("state");
    assert.ok(after.messages.some(m => m.replyTo === "assign" && m.status === "sent"));
    assert.deepEqual(after.jobs, []);
  } finally { await app.stop(); }
  app = await launch(cwd, t.signal);
  try {
    assert.equal((await app.api("state")).bootstrap, false);
    const { active } = await app.api("settings");
    assert.equal(active.pa.avatar, "ninja_skippy");
    assert.equal(active.shadow.avatar, "researcher_rollie");
    assert.equal(active.workers[1].avatar, "student_snoozy");
    assert.equal(active.schedules[0].id, "brief");
    const summary = await say(app, "read", "Settings?");
    assert.match(summary, /Default Worker · Reviewer \[reviewer\]/);
    assert.match(summary, /PA · Avatar Skippy · Ninja \[ninja_skippy\]/);
    assert.match(summary, /Shadow · .*Avatar Rollie · Researcher \[researcher_rollie\]/);
    assert.match(summary, /Reviewer \[reviewer\].*Avatar Snoozy · Student \[student_snoozy\]/);
  } finally { await app.stop(); }
});

test("PA applies reversible settings through the enabled host services in an isolated home", async t => {
  const cwd = await mockClaude(t, script);
  const path = join(cwd, "profile.json");
  const source = JSON.parse(await readFile(path, "utf8"));
  source.plugins.push({ id: "shadow-goals", config: { path: "goals.sqlite", intervalMs: 0 } });
  await writeFile(path, JSON.stringify(source));
  await writeFile(join(cwd, "release.md"), "stable release");
  const app = await launch(cwd, t.signal);
  try {
    assert.match(await say(app, "remember", "Call me Sam."), /keep that in mind/);
    assert.match(await say(app, "forget", "Forget that name."), /Deleted preference/);
    assert.match(await say(app, "watch", "Watch the changelog."), /g1.*Watching.*release.md/);
    assert.match(await say(app, "pause", "Pause that watch."), /g1.*Paused/);
    const { goals, autostart } = await app.api("state");
    assert.equal(goals[0].enabled, false);
    if (autostart.supported) {
      assert.equal(autostart.enabled, false);
      assert.match(await say(app, "start", "Start at login."), /Start at login enabled/);
      assert.equal((await app.api("state")).autostart.enabled, true);
      assert.match(await say(app, "stop", "Disable login startup."), /Start at login disabled/);
      assert.equal((await app.api("state")).autostart.enabled, false);
    }
  } finally { await app.stop(); }
});

test("PA can look up each cat and theme and confirms the saved preset in either language", () => {
  const prefs = new Preferences(profile("runtime-codex", "executor-local",
    { id: "store-sqlite", config: { path: ":memory:" } }), true);
  for (const theme of themes) {
    const row = configurationSkill.split("\n").find(s => s.startsWith(theme.zh + "/" + theme.en + " "));
    for (const [i, cat] of cats.entries()) {
      const avatar = theme.keys[i];
      assert.ok(row?.includes(`${cat.zh}/${cat.en}=${avatar}`), avatar);
      const action = { target: "worker:default", changes: { avatar } };
      assert.ok(configure(prefs, action, false).endsWith(`头像 ${cat.zh} · ${theme.zh} [${avatar}]`));
      assert.equal(prefs.active.workers[0].avatar, avatar);
      assert.ok(configure(prefs, action, true).endsWith(`Avatar ${cat.en} · ${theme.en} [${avatar}]`));
    }
  }
});

test("partial role edits reuse runtime validation and cannot activate a different settings draft", () => {
  const prefs = new Preferences(profile("runtime-codex", "executor-local",
    { id: "store-sqlite", config: { path: ":memory:" } }), true);
  const changes = [];
  const patch = (target, changeset) => configure(prefs, { target, changes: changeset }, false, revision => changes.push(revision));
  const start = prefs.read();
  for (const [target, fields] of [
    ["pa", { cwd: "../directory-does-not-exist" }], ["pa", { runtime: "unknown" }],
    ["pa", { runtime: "codex", effort: "bad id" }], ["shadow", { dailyBudget: -1 }],
    ["pa", { avatar: "ninja_kitten" }], ["shadow", { avatar: "Researcher_Rollie" }],
    ["worker:default", { avatar: "injected" }], ["worker:default", { webSearch: true }],
    ["worker:missing", { name: "Test" }], ["defaults", { notifyId: "not-connected" }],
    ["defaults", { connections: [] }], ["defaults", { command: "/bin/sh" }],
  ]) assert.throws(() => patch(target, fields), TypeError, JSON.stringify(fields));
  assert.deepEqual(prefs.read(), start);
  assert.match(patch("pa", { model: "gpt-5", effort: "medium", cwd: process.cwd() }), /等待空闲/);
  assert.equal(prefs.active.pa.model, undefined);
  prefs.activate();
  assert.equal(prefs.active.pa.effort, "medium");
  patch("pa", { runtime: "claude" });
  prefs.activate();
  assert.equal(prefs.active.pa.model, undefined);
  assert.equal(prefs.active.pa.effort, undefined);
  patch("shadow", { runtime: "codex", dailyBudget: 4 });
  prefs.activate();
  assert.equal(prefs.active.shadow.dailyBudget, 4);
  assert.equal(prefs.active.shadowRuntime, "codex");
  patch("worker:default", { runtime: "deepseek", timeoutMs: 30000 });
  prefs.activate();
  assert.equal(prefs.active.workers[0].runtime, "deepseek");
  assert.equal(changes.length, 4);
  const draft = prefs.save({ ...prefs.active, paPrompt: "Draft" });
  assert.match(patch("shadow", { reactive: false }), /本次未修改/);
  assert.equal(changes.length, 4);
  assert.deepEqual(prefs.read(), draft);
});
