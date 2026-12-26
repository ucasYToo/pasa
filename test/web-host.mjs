import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { profile, userMessage } from "./fixtures.mjs";

const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));

// Only start an isolated loopback CLI and a local Claude-compatible executable.
export async function mockClaude(t, script, assistant = {}) {
  const mock = String.raw`#!/usr/bin/env node
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("local-test");
  process.exit(0);
}
const get = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
const session_id = get("--session-id") || get("--resume");
const system = get("--append-system-prompt") || "";
const input = readFileSync(0, "utf8");
${userMessage.toString()}
const userText = userMessage(input, "");
${script}
console.log(JSON.stringify({ session_id, type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result }));
`;

  const cwd = await mkdtemp(join(tmpdir(), "pasa-web-host-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const command = join(cwd, "mock-claude.mjs");
  await writeFile(command, mock, { mode: 0o755 });
  await writeFile(join(cwd, "profile.json"), JSON.stringify(profile({ id: "assistant", config: assistant }, "core", "executor-local",
    { id: "store-sqlite", config: { path: "state.sqlite" } },
    { id: "runtime-claude", config: { command } }, { id: "channel-web", config: { port: 0 } })));

  return cwd;
}

export async function launch(cwd, signal) {
  const child = spawn(process.execPath, [entry, "--web", "profile.json"], {
    cwd, signal, env: { PATH: dirname(process.execPath), HOME: cwd },
  });
  const exit = once(child, "exit");
  let stderr = "";
  child.stderr.on("data", bytes => { stderr += bytes; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const listen = async () => {
    const { value } = await lines.next();
    assert.match(value || "", /^Pasa · http:\/\/127\.0\.0\.1:\d+$/, stderr);
    return value.split(" ").at(-1);
  };
  const url = await listen();
  async function api(path, input, expected = 200) {
    const response = await fetch(url + "/api/" + path, {
      ...(input && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }),
      signal: AbortSignal.timeout(4000),
    });
    const value = await response.json();
    assert.equal(response.status, expected, value.error);
    return value;
  }
  async function state(predicate) {
    for (let n = 0; n < 150; ++n) {
      const snapshot = await api("state");
      if (predicate(snapshot)) return snapshot;
      await delay(25);
    }
    assert.fail("Timed out waiting for local PA or Worker. " + stderr);
  }
  return {
    api, state,
    async apply() {
      await api("apply", {}, 202);
      assert.equal(await listen(), url);
      const update = await api("settings");
      assert.equal(update.pending, false, update.error);
    },
    async stop() {
      child.kill("SIGTERM");
      assert.equal((await exit)[0], 0, stderr);
    },
  };
}

export function storedTraces(cwd) {
  const db = new DatabaseSync(join(cwd, "state.sqlite"), { readOnly: true });
  try {
    return db.prepare("SELECT * FROM traces").all();
  } finally {
    db.close();
  }
}
