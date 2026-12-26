import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { shellCommand } from "../packages/observer-hooks/dist/adapter.js";
import { codexAdapter } from "../packages/observer-hooks/dist/codex.js";

const events = ["SessionStart", "UserPromptSubmit", "PreModelRequest", "PostModelRequest",
  "PreToolUse", "PostToolUse", "Stop", "Interrupt", "SessionEnd"];

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "pasa codex '"));
  const { HOME, CODEX_HOME } = process.env;
  t.after(() => {
    if (HOME === undefined) delete process.env.HOME;
    else process.env.HOME = HOME;
    if (CODEX_HOME === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = CODEX_HOME;
    rmSync(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  delete process.env.CODEX_HOME;
  assert.deepEqual(codexAdapter.paths(), [join(home, ".codex", "hooks.json")]);
  process.env.CODEX_HOME = home;
  const file = join(home, "hooks.json");
  assert.deepEqual(codexAdapter.paths(), [file]);
  return { home, file, config: join(home, "config.toml"),
    command: [process.execPath, join(home, "native-capture.js"), "codex", randomUUID()] };
}

test("Codex hooks coexist across instances, preserve unrelated hooks and leave trust to Codex", t => {
  const { file, config, command } = fixture(t);
  const other = [...command.slice(0, -1), randomUUID()];
  const original = { description: "fixture", hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo unrelated" }] }],
    PreCompact: [{ hooks: [{ type: "command", command: "echo compact" }] }],
  } };
  const settings = "[hooks.state]\n";
  writeFileSync(config, settings);
  writeFileSync(file, JSON.stringify(original));
  assert.equal(codexAdapter.registered(command), false);
  codexAdapter.configure(command, true);
  const installed = readFileSync(file, "utf8");
  const { hooks } = JSON.parse(installed);
  assert.deepEqual(Object.keys(hooks).sort(), [...events, "PreCompact"].sort());
  for (const name of events) {
    assert.deepEqual(hooks[name].at(-1), { hooks: [{ type: "command", command: shellCommand(command), timeout: 3 }] });
  }
  codexAdapter.configure(command, true);
  assert.equal(readFileSync(file, "utf8"), installed);
  assert.equal(codexAdapter.registered(command), true);
  assert.equal(codexAdapter.registered(other), false);
  codexAdapter.configure(other, true);
  codexAdapter.configure(command, false);
  codexAdapter.configure(command, false);
  assert.equal(codexAdapter.registered(command), false);
  assert.equal(codexAdapter.registered(other), true);
  codexAdapter.configure(other, false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), original);
  assert.equal(readFileSync(config, "utf8"), settings);
});

test("Codex registration never overwrites invalid user settings", t => {
  const { file, command } = fixture(t);
  for (const bad of ["{", '{"hooks":{"Stop":"bad"}}']) {
    writeFileSync(file, bad);
    for (const enabled of [true, false]) assert.throws(() => codexAdapter.configure(command, enabled));
    assert.equal(readFileSync(file, "utf8"), bad);
  }
});

// Opt-in real CLI compatibility check. No thread, sign-in, approval, or model invocation.
if (process.env.PASA_TEST_CODEX_HOOKS === "1") test("Codex discovers the same user hooks in two projects, then forgets removed hooks", { timeout: 15000 }, async t => {
  const { home, command } = fixture(t);
  const cwds = [join(home, "alpha"), join(home, "beta")];
  for (const cwd of cwds) mkdirSync(cwd);
  async function list() {
    const child = spawn("codex", ["app-server"], {
      cwd: home, env: {
        HOME: home, CODEX_HOME: home, PATH: process.env.PATH, TMPDIR: home,
        HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
      }, timeout: 6000,
    });
    child.stderr.resume();
    const exit = once(child, "exit");
    const send = (method, id, params) => child.stdin.write(JSON.stringify({ method, id, params }) + "\n");
    try {
      send("initialize", 1, { clientInfo: { name: "local_test", version: "1" }, capabilities: { experimentalApi: true } });
      for await (const line of createInterface({ input: child.stdout })) {
        const message = JSON.parse(line);
        assert.ok(!message.error, message.error?.message);
        if (message.id === 1) {
          send("initialized", undefined, {});
          send("hooks/list", 2, { cwds });
        }
        if (message.id === 2) return message.result.data.map(item => item.hooks.filter(h => h.source === "user"));
      }
      assert.fail("Codex exited before hooks/list");
    } finally {
      child.stdin.end();
      await exit;
    }
  }
  codexAdapter.configure(command, true);
  const projects = await list();
  assert.equal(projects.length, cwds.length);
  for (const hooks of projects) {
    assert.equal(hooks.length, events.length);
    assert.ok(hooks.every(h => h.command === shellCommand(command) && h.enabled && h.trustStatus === "untrusted"));
  }
  codexAdapter.configure(command, false);
  assert.deepEqual(await list(), [[], []]);
});
