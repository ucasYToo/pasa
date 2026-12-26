import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { sessionObserverPlugin, shadowTriggersPlugin, shadowWakeEvent } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { activityViewKey, externalSessionEvent, observationProviderKey, traceStoreKey } from "@pasa/types";
import { hooksPlugin } from "@pasa/observer-hooks";
import { endpoint, exchange } from "../packages/observer-hooks/dist/transport.js";
import { plugin, profile } from "./fixtures.mjs";
import { claudeEnvironment } from "./fixtures/claude.mjs";

const launch = fileURLToPath(new URL("../packages/observer-hooks/dist/launch.js", import.meta.url));
const capture = fileURLToPath(new URL("../packages/observer-hooks/dist/capture.js", import.meta.url));
const hookTest = process.platform === "win32" ? test.skip : test;

function workspaceFor(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "pasa hooks '")));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  return workspace;
}

async function run(script, cwd, extra = {}, input = "") {
  const child = spawn(process.execPath, [script], {
    cwd, timeout: 8000,
    env: { HOME: cwd, PATH: cwd + ":" + process.env.PATH, TMPDIR: tmpdir(), ...extra },
  });
  child.stdin.end(input);
  let error = "";
  child.stderr.on("data", (chunk) => error += chunk);
  const [code] = await once(child, "close");
  assert.equal(code, 0, error);
}

hookTest("project launch injects ephemeral hooks, streams one redacted timeline and releases the socket", async (t) => {
  const workspace = workspaceFor(t);
  const observations = [];
  const wakes = [];
  const probe = plugin("fixture", {
    setup(ctx) {
      ctx.on(externalSessionEvent, (event) => { observations.push(event); });
      ctx.on(shadowWakeEvent, ({ changes }) => { wakes.push(...changes); });
    },
  });
  const kernel = new Kernel([hooksPlugin, sessionObserverPlugin, sqliteStorePlugin, shadowTriggersPlugin, probe]);
  t.after(() => kernel.stop());
  await kernel.start(profile(
    { id: "observer-hooks", config: { workspace } },
    { id: "session-observer", config: { workspaces: [workspace] } },
    { id: "store-sqlite", config: { path: ":memory:" } },
    "shadow-triggers", "fixture",
  ));
  writeFileSync(join(workspace, "claude"), `#!/usr/bin/env node
const { execSync } = require("node:child_process");
const settings = process.argv.indexOf("--settings");
if (process.env.EXPECT_PLAIN) process.exit(settings === -1 ? 0 : 2);
const { hooks } = JSON.parse(process.argv[settings + 1]);
for (const hook_event_name of ["SessionStart", "SessionStart", "UserPromptSubmit", "Stop", "Stop", "SessionEnd", "SessionEnd"]) {
  execSync(hooks[hook_event_name][0].hooks[0].command, { input: JSON.stringify({
    hook_event_name, session_id: process.env.TEST_SESSION, cwd: process.cwd(),
    prompt: "SECRET-PROMPT", last_assistant_message: "SECRET-REPLY", transcript_path: "SECRET-TRANSCRIPT",
  }) });
}
`, { mode: 0o700 });
  await run(launch, workspace, { PASA_MANAGED: "1", EXPECT_PLAIN: "1" });
  assert.equal(observations.length, 0);
  const sessionId = randomUUID();
  await run(launch, workspace, { TEST_SESSION: sessionId });
  assert.deepEqual(observations.map((o) => [o.kind, o.status]), [
    ["session.start", "waiting-input"], ["turn.start", "running"],
    ["turn.stop", "waiting-input"], ["session.end", "completed"],
  ]);
  assert.ok(observations.every((o) => o.origin === "external" && o.summary === null));
  const activity = kernel.get(activityViewKey).list();
  assert.equal(activity.length, 1);
  assert.equal(activity[0].access, "observe");
  assert.equal(activity[0].status, "completed");
  const trace = kernel.get(traceStoreKey).list({ sessionId });
  assert.equal(trace.length, 4);
  assert.equal(new Set(trace.map((span) => span.traceId)).size, 1);
  assert.doesNotMatch(JSON.stringify({ observations, activity, trace }), /SECRET/);
  for (let i = 0; wakes.length < 2 && i < 60; ++i) await delay(30);
  assert.deepEqual(wakes.map((o) => o.kind), ["session.start", "session.end"]);
  await kernel.stop();
  assert.equal(existsSync(endpoint(workspace)), false);
  await run(launch, workspace, { EXPECT_PLAIN: "1" });
});

hookTest("unmatched hooks stay unknown, managed and unrelated workspaces are skipped, disconnects lose certainty", async (t) => {
  const workspace = workspaceFor(t);
  const outside = workspaceFor(t);
  assert.throws(() => hooksPlugin.prepare({ workspace: "." }), /absolute/);
  const kernel = new Kernel([hooksPlugin]);
  t.after(() => kernel.stop());
  await kernel.start(profile({ id: "observer-hooks", config: { workspace } }));
  const provider = kernel.get(observationProviderKey);
  const events = [];
  await assert.rejects(provider.subscribe([outside], async () => {}), /must match/);
  const close = await provider.subscribe([workspace], async (entry) => { events.push(entry); });
  const link = await exchange(workspace, { launch: true });
  const sessionId = randomUUID();
  const env = { PASA_HOOK_INSTANCE: link.data.instanceId, PASA_HOOK_WORKSPACE: workspace };
  const payload = JSON.stringify({ cwd: workspace, session_id: sessionId, hook_event_name: "SessionStart" });
  await run(capture, workspace, { ...env, PASA_MANAGED: "1" }, payload);
  await run(capture, outside, env, payload);
  assert.deepEqual(events, []);
  await run(capture, workspace, { ...env, PASA_HOOK_INSTANCE: "unknown" }, payload);
  assert.equal(events[0].origin, "unknown");
  await run(capture, workspace, env, payload);
  assert.equal(events[1].origin, "external");
  link.socket.end();
  await once(link.socket, "close");
  for (let i = 0; events.length < 3 && i < 20; ++i) await delay(10);
  assert.equal(events.at(-1).status, "unknown");
  const resume = await exchange(workspace, { launch: true });
  const resumed = { ...env, PASA_HOOK_INSTANCE: resume.data.instanceId };
  await run(capture, workspace, resumed, payload);
  await run(capture, workspace, resumed, payload.replace("SessionStart", "StopFailure"));
  await run(capture, workspace, resumed, payload.replace("SessionStart", "SessionEnd"));
  assert.ok(events[3].sequence > events[2].sequence);
  assert.notEqual(events[1].instanceId, events[3].instanceId);
  assert.equal(events.at(-1).status, "error");
  await close();
  assert.equal(existsSync(endpoint(workspace)), false);
});

// Opt in to running an installed Claude Code binary. Only the model endpoint is simulated.
if (process.env.PASA_TEST_CLAUDE_HOOKS === "1") hookTest("Claude Code CLI emits real session and turn hooks", async (t) => {
  const workspace = workspaceFor(t);
  const home = workspaceFor(t);
  const kernel = new Kernel([hooksPlugin]);
  t.after(() => kernel.stop());
  await kernel.start(profile({ id: "observer-hooks", config: { workspace } }));
  const events = [];
  await kernel.get(observationProviderKey).subscribe([workspace], async (event) => { events.push(event); });
  const child = spawn(process.execPath, [
    launch, "--setting-sources", "", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands",
    "--tools", "", "--permission-mode", "dontAsk", "-p", "Say PASA_LOCAL_OK.",
  ], {
    cwd: workspace, stdio: ["ignore", "pipe", "pipe"], timeout: 18000,
    env: await claudeEnvironment(t, home),
  });
  let out = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.stderr.resume();
  const [code] = await once(child, "close");
  assert.equal(code, 0);
  assert.equal(out.trim(), "PASA_LOCAL_OK");
  assert.deepEqual(events.map((o) => o.kind), ["session.start", "turn.start", "turn.stop", "session.end"]);
  assert.doesNotMatch(JSON.stringify(events), /PASA_LOCAL_OK/);
});
