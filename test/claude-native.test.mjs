import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { claudeEnvironment } from "./fixtures/claude.mjs";

const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));
const profile = fileURLToPath(new URL("../examples/local.json", import.meta.url));

async function start(cwd, env) {
  const child = spawn(process.execPath, [entry, "--web", profile, "--port", "0"], { cwd, env, timeout: 30000 });
  const done = once(child, "exit");
  let errors = "";
  child.stderr.on("data", chunk => { errors += chunk; });
  const { value } = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
  assert.match(value, /^Pasa · http:\/\/127\.0\.0\.1:\d+$/, errors);
  const origin = value.split(" ").at(-1);
  assert.notEqual(new URL(origin).port, "4173");
  return {
    async get(path) {
      const reply = await fetch(origin + "/api/" + path);
      assert.equal(reply.status, 200, errors);
      return reply.json();
    },
    async configure(enabled) {
      const reply = await fetch(origin + "/api/observation", {
        method: "POST", headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ runtime: "claude", enabled }),
      });
      assert.equal(reply.status, 200, await reply.text() + errors);
    },
    async stop() {
      child.kill("SIGTERM");
      assert.deepEqual(await done, [0, null], errors);
    },
  };
}

// Real Claude Code, isolated user settings, mock model. No launcher or injected --settings.
if (process.env.PASA_TEST_CLAUDE_HOOKS === "1" && process.platform !== "win32") {
  test("one Claude Code switch observes separate repositories across restarts, then uninstalls", { timeout: 50000 }, async t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pasa-native-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cwd = join(root, "instance");
    const projects = new Map([
      [join(cwd, "test project"), "本地测试 A：Say PASA_LOCAL_OK."],
      [join(root, "other project"), "本地测试 B：Say PASA_LOCAL_OK."],
    ]);
    for (const workspace of projects.keys()) mkdirSync(workspace, { recursive: true });
    const env = await claudeEnvironment(t, join(root, "home"));
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    const settings = join(env.CLAUDE_CONFIG_DIR, "settings.json");
    const existing = { env: { PASA_HOOK_FIXTURE: "ok" } };
    writeFileSync(settings, JSON.stringify(existing));

    let host = await start(cwd, env);
    try {
      await host.configure(true);
      const registered = JSON.parse(readFileSync(settings, "utf8"));
      assert.match(registered.hooks.SessionStart[0].hooks[0].command, /native-capture\.js/);
      await host.stop();
      host = await start(cwd, env);
      const source = (await host.get("state")).observation.find(s => s.runtime === "claude");
      assert.ok(source.enabled && source.listening && source.registered);
      for (const [workspace, prompt] of projects) {
        const { stdout } = await promisify(execFile)("claude", [
          "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands",
          "--tools", "", "--permission-mode", "dontAsk", "-p", prompt,
        ], { cwd: workspace, env, timeout: 18000 });
        assert.equal(stdout.trim(), "PASA_LOCAL_OK");
      }
      const state = await host.get("state");
      assert.deepEqual(state.jobs, []);
      assert.equal(state.activities.length, projects.size);
      assert.deepEqual(new Set(state.activities.map(a => a.workspace)), new Set(projects.keys()));
      const transcripts = new Map();
      for (const { runtime, origin, access, status, sessionId, workspace } of state.activities) {
        assert.deepEqual([runtime, origin, access, status], ["claude", "external", "observe", "completed"]);
        const local = "local?runtime=claude&sessionId=" + encodeURIComponent(sessionId);
        const steps = await host.get(local);
        assert.deepEqual(steps.map(s => s.kind), ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"]);
        assert.deepEqual(steps.filter(s => s.role).map(s => [s.role, s.text]),
          [["user", projects.get(workspace)], ["assistant", "PASA_LOCAL_OK"]]);
        transcripts.set(local, steps);
      }
      assert.equal(transcripts.size, projects.size);
      assert.doesNotMatch(JSON.stringify(await host.get("traces")), /PASA_LOCAL_OK/);

      await host.stop();
      host = await start(cwd, env);
      assert.deepEqual((await host.get("state")).activities, state.activities);
      for (const [local, steps] of transcripts) assert.deepEqual(await host.get(local), steps);
      await host.configure(false);
      assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), existing);
      assert.deepEqual((await host.get("state")).activities, []);
      for (const local of transcripts.keys()) assert.deepEqual(await host.get(local), []);
    } finally {
      await host.stop();
    }
  });
}
