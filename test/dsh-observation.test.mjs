import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { dshAdapter } from "../packages/observer-hooks/dist/dsh.js";
import { apply } from "../packages/observer-hooks/dist/dsh-hook.js";

function fixture(t) {
  // Leave room for the Unix socket even on hosts with a long system TMPDIR.
  const home = realpathSync(mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "pasa dsh '")));
  const before = { DSH_HOME: process.env.DSH_HOME, HOME: process.env.HOME };
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { force: true, recursive: true });
  });
  process.env.HOME = home;
  delete process.env.DSH_HOME;
  assert.equal(dshAdapter.paths()[0], join(home, ".dsh/profiles/desktop/cordis.patch.yml"));
  const dsh = process.env.DSH_HOME = join(home, "dsh");
  const paths = dshAdapter.paths();
  assert.deepEqual(paths, ["desktop", "web", "headless"].map(profile =>
    join(dsh, "profiles", profile, "cordis.patch.yml")));
  for (const path of paths) mkdirSync(dirname(path), { recursive: true });
  const capture = join(home, "test capture.cjs");
  const output = join(home, "received.jsonl");
  writeFileSync(capture, `const fs = require("node:fs");
    fs.appendFileSync(__dirname+"/received.jsonl", fs.readFileSync(0, "utf8")+"\\n");`);
  const events = () => existsSync(output) ? readFileSync(output, "utf8").trim().split("\n").map(JSON.parse) : [];
  return { home, dsh, paths, events, command: [process.execPath, capture, "deepseek", randomUUID()] };
}

test("DSH registrations preserve the user's patch dialect, coexist and uninstall independently", t => {
  const { paths, command } = fixture(t);
  const other = [...command.slice(0, -1), randomUUID()];
  const patches = ["# My profile\n[]\n", "- id: timer\r\n  disabled: !!js 'true'\r\n", "# headless\n[]\n"];
  paths.forEach((file, i) => writeFileSync(file, patches[i]));
  assert.equal(dshAdapter.registered(command), false);
  dshAdapter.configure(command, true);
  const installed = paths.map(path => readFileSync(path, "utf8"));
  dshAdapter.configure(command, true);
  assert.deepEqual(paths.map(path => readFileSync(path, "utf8")), installed);
  assert.equal(dshAdapter.registered(command), true);
  dshAdapter.configure(other, true);
  dshAdapter.configure(command, false);
  dshAdapter.configure(command, false);
  assert.equal(dshAdapter.registered(command), false);
  assert.equal(dshAdapter.registered(other), true);
  dshAdapter.configure(other, false);
  for (const [index, path] of paths.entries()) {
    assert.equal(readFileSync(path, "utf8"), patches[index]);
    assert.deepEqual(readdirSync(dirname(path)), ["cordis.patch.yml"]);
  }
});

test("DSH refuses unfamiliar overlays before editing any of the profiles", t => {
  const { paths, command } = fixture(t);
  writeFileSync(paths[2], "unsupported: example");
  assert.throws(() => dshAdapter.configure(command, true));
  assert.equal(readFileSync(paths[2], "utf8"), "unsupported: example");
  assert.ok(paths.slice(0, 2).every(path => !existsSync(path)));
});

test("DSH only forwards public user text, settled replies and event metadata from root sessions", async t => {
  const { home, command, events } = fixture(t);
  const on = {};
  const ctx = { on(event, fn) { on[event] = fn; } };
  const managed = process.env.PASA_MANAGED;
  process.env.PASA_MANAGED = "1";
  try { apply(ctx, { command }); }
  finally {
    if (managed === undefined) delete process.env.PASA_MANAGED;
    else process.env.PASA_MANAGED = managed;
  }
  assert.deepEqual(on, {});
  apply(ctx, { command });
  const session = { id: "session-test", header: { cwd: home } };
  const child = { id: "child", header: { cwd: home, parentSession: session.id } };
  on["session/created"](child);
  on["session/event"](child, { type: "turn/start", data: { turn: 1 } });
  const send = (type, data) => on["session/event"](session, { type, data });
  const content = text => [{ type: "text", text }, { type: "reasoning", text: "internal" }];
  send("turn/start", { turn: 2 });
  send("user/message", { role: "user", content: content("system"), source: { kind: "context" } });
  send("user/message", { role: "user", content: content("hello"), source: { kind: "user" } });
  send("request/context", { model: "local-test" });
  on["agent/assistant-stream"]({ frame: { type: "start" }, agent: { session } });
  send("assistant/message", { message: { role: "assistant", content: content("interim"), source: { kind: "model" } } });
  send("tool/call", { name: "read", callId: "test", arguments: "secret-input" });
  send("tool/result", { message: { toolCallId: "test", content: content("secret-output"), isError: true } });
  send("assistant/message", { message: { role: "assistant", content: content("done"), source: { kind: "model" } },
    usage: { inputTokens: 14, cacheReadTokens: 7, outputTokens: 2 } });
  send("turn/end", { reason: { kind: "completed" } });
  on["session/disposed"](session);
  for (let i = 0; i < 150 && events().length < 9; i++) await wait(30);
  const records = events();
  assert.deepEqual(records.map(row => row.hook_event_name), ["SessionStart", "UserPromptSubmit", "ModelStart", "ModelEnd",
    "PreToolUse", "PostToolUseFailure", "ModelEnd", "Stop", "SessionEnd"]);
  assert.ok(records.every(row => row.session_id === session.id));
  assert.equal(records[1].prompt, "hello");
  assert.equal(records[2].model, "local-test");
  assert.equal(records[5].tool_name, "read");
  assert.deepEqual(records[6].token_usage, { input_tokens: 14, output_tokens: 2, cached_input_tokens: 7 });
  assert.equal(records[7].last_assistant_message, "done");
  assert.doesNotMatch(JSON.stringify(records), /internal|secret-|interim|system/);
});

// Run only with an installed DSH CLI. No user credentials, launcher alias, --patch or cloud model.
if (process.env.PASA_TEST_DSH_HOOKS === "1") test("real DSH headless sends Cordis events to Pasa Web until observation is turned off", { timeout: 25000 }, async t => {
  const { paths, home, dsh } = fixture(t);
  const workspace = join(home, "project");
  mkdirSync(workspace);
  const env = { HOME: home, TMPDIR: home, DSH_HOME: dsh, PATH: process.env.PATH };
  const desktop = "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh";
  const bin = existsSync(desktop) ? desktop : "dsh";
  let calls = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.url.includes("models")) return res.end(JSON.stringify({ object: "list", data: [{ id: "deepseek-flash", object: "model" }] }));
    const { model } = JSON.parse(raw);
    const tool = calls++ === 0;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", content: [], model,
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 17, output_tokens: 0 } } });
    send("content_block_start", { index: 0, content_block: tool ?
      { type: "tool_use", id: "call_1", name: "read", input: {} } : { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: tool ?
      { type: "input_json_delta", partial_json: '{"file_path":"probe.txt"}' } : { type: "text_delta", text: "mock output" } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
    send("message_stop", {});
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  writeFileSync(join(workspace, "probe.txt"), "secret-content");
  writeFileSync(paths[2], [
    "- id: llm-deepseek", "  config:", "    baseURL: http://127.0.0.1:" + server.address().port,
    ...["llm-deepseek-account", "session-title-llm", "session-telemetry-otel", "session-log-deepseek", "tool-web"]
      .map(id => "- id: " + id + "\n  disabled: true"),
  ].join("\n") + "\n");
  const run = () => promisify(execFile)(bin, ["headless", "--json", "mock question"], {
    cwd: workspace, timeout: 10000, env: { ...env, DEEPSEEK_API_KEY: "mock" },
  });
  const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));
  const profile = fileURLToPath(new URL("../examples/local.json", import.meta.url));
  const child = spawn(process.execPath, [entry, "--web", profile, "--port", "0"], { cwd: home, env, signal: t.signal });
  const exit = once(child, "exit");
  let stderr = "";
  child.stderr.on("data", bytes => { stderr += bytes; });
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const { value } = await lines.next();
    assert.match(value || "", /^Pasa · http:\/\/127\.0\.0\.1:\d+$/, stderr);
    const origin = value.split(" ").at(-1);
    const api = async (route, body) => {
      const response = await fetch(origin + "/api/" + route, {
        ...(body && { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(4000),
      });
      const result = await response.json();
      assert.equal(response.status, 200, result.error);
      return result;
    };
    const observation = state => state.observation.find(source => source.runtime === "deepseek");
    assert.equal(observation(await api("state")).enabled, false);
    await api("observation", { runtime: "deepseek", enabled: true });
    const source = observation(await api("state"));
    assert.ok(source.enabled && source.registered && source.listening);
    assert.match((await run()).stdout, /mock output/);
    const state = await api("state");
    assert.doesNotMatch(JSON.stringify(state), /mock question|mock output|secret-content/);
    const sessions = state.activities;
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].status, "completed");
    assert.equal(sessions[0].origin, "external");
    assert.equal(sessions[0].runtime, "deepseek");
    assert.equal(sessions[0].workspace, workspace);
    const route = "local?runtime=deepseek&sessionId=" + encodeURIComponent(sessions[0].sessionId);
    const records = await api(route);
    assert.deepEqual(records.map(row => row.kind), ["SessionStart", "UserPromptSubmit", "ModelStart", "ModelEnd",
      "PreToolUse", "PostToolUse", "ModelStart", "ModelEnd", "Stop", "SessionEnd"]);
    assert.equal(records[1].role, "user");
    assert.equal(records[1].text, "mock question");
    assert.equal(records[4].tool, "read");
    assert.equal(records[5].tool, "read");
    assert.match(records[7].detail, /↑ 17.*↓ 5/);
    assert.equal(records[8].role, "assistant");
    assert.equal(records[8].text, "mock output");
    assert.doesNotMatch(JSON.stringify(records), /probe\.txt|secret-content/);
    const traces = async () => (await api("traces")).filter(e => e.actor === "external");
    const history = await traces();
    assert.equal(history.length, 10);
    assert.doesNotMatch(JSON.stringify(history), /mock question|mock output|secret-content/);
    await api("observation", { runtime: "deepseek", enabled: false });
    assert.match((await run()).stdout, /mock output/);
    assert.deepEqual(await traces(), history);
    const stopped = await api("state");
    assert.equal(observation(stopped).enabled, false);
    assert.deepEqual(stopped.activities, []);
    assert.deepEqual(await api(route), []);
  } finally {
    child.kill("SIGTERM");
    assert.equal((await exit)[0], 0, stderr);
  }
});
