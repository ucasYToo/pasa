#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const value = option => args.includes(option) ? args[args.indexOf(option) + 1] : undefined;
if (args.includes("--version")) {
  console.log("mock");
  process.exit(0);
}
assert.equal(process.env.PASA_MANAGED, "1");
const write = frame => console.log(JSON.stringify(frame));
const hold = () => { setInterval(() => {}, 1_000); };
const secret = "fixture-private-details";

if (args.includes("--input-format")) {
  assert.equal(value("--tools"), "");
  assert.ok(args.includes("--no-session-persistence"));
  const request = JSON.parse(readFileSync(0, "utf8"));
  assert.equal(request.request.subtype, "initialize");
  write({ type: "system", private: secret });
  write({ type: "control_response", response: { subtype: "success", request_id: request.request_id, response: {
    account: secret, models: [
      { value: "default", resolvedModel: "preview-9" },
      { value: "preview", resolvedModel: "preview-9", displayName: "Preview", supportedEffortLevels: ["low", "xhigh"] },
      { value: "fast", displayName: "Fast", supportsEffort: false },
    ],
  } } });
  process.exit(0);
}
if (args.includes("--dump-config-schema")) {
  assert.equal(value("--profile"), "sdk");
  const entries = [{ id: "llm-deepseek", configRef: "#/$defs/official" }, { id: "llm-deepseek-account", configRef: "#/$defs/account" }];
  write({ "x-cordis": { entries }, $defs: {
    official: { anyOf: [{ properties: { models: { default: [{ id: "preview", name: "Preview", private: secret }] } } }] },
    account: { anyOf: [{ properties: { reasoningEffort: { anyOf: [{ const: "off" }, { const: "high" }] } } }] },
  } });
  process.exit(1); // dsh can return a partial but usable schema.
}

if (args.includes("--print")) {
  assert.equal(value("--output-format"), "stream-json");
  assert.equal(value("--permission-mode"), "dontAsk");
  assert.ok(args.includes("--safe-mode") && args.includes("--strict-mcp-config"));
  const resume = args.includes("--resume");
  const session_id = value(resume ? "--resume" : "--session-id");
  const text = readFileSync(0, "utf8");
  if (text === "check") {
    assert.equal(value("--append-system-prompt"), "fresh prompt");
    assert.equal(value("--tools"), "");
    assert.equal(value("--model"), "test-model");
  } else assert.equal(value("--tools"), "Read,Glob,Grep");
  const result = {
    session_id, type: "result", subtype: "success", is_error: text === "fail",
    stop_reason: text === "truncated" ? "max_tokens" : "end_turn",
    result: text === "cwd" ? process.cwd() : text === "selection" ? JSON.stringify([value("--model"), value("--effort"), resume])
      : text === "fail" ? secret : resume ? "continued" : "ok",
  };
  write({ ...result, session_id: "stale", result: secret });
  write({ type: "assistant", session_id, message: { content: [{ type: "thinking", thinking: secret }] } });
  if (text === "tool" || text === "hold") {
    write({ type: "assistant", session_id, message: { content: [{ type: "tool_use", id: "call", name: "Read", input: secret }] } });
    if (text === "hold") hold();
    else write({ type: "user", session_id, message: { content: [
      { type: "tool_result", tool_use_id: "call", content: secret, is_error: true },
    ] } });
    result.usage = { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2, other: secret };
    result.total_cost_usd = 0.001;
  }
  if (text !== "hold" && text !== "missing") write(result);
} else {
  assert.equal(value("--profile"), "sdk");
  assert.equal(process.env.DSH_PERMISSION_MODE, "read-only");
  const overlay = JSON.parse(readFileSync(value("--patch"), "utf8"));
  const patch = id => overlay.find(item => item.id === id);
  assert.ok(patch("tool-bash").disabled && patch("session-log-deepseek").disabled);
  let resume, sessionId, model, effort, directory;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    const respond = (result = {}) => write({ jsonrpc: "2.0", id, result });
    const event = (type, data, target = sessionId) => write({
      jsonrpc: "2.0", method: "session.event",
      params: { sessionId: target, event: { type, data: { turn: 1, ...data } } },
    });
    if (method === "initialize") {
      assert.equal(params.provider, "deepseek-account");
      assert.equal(realpathSync(params.cwd), process.cwd());
      model = params.model;
      effort = params.reasoningEffort;
      respond({ serverInfo: { name: "deepseek-harness-sdk-runtime" } });
    } else if (method === "session/resume") {
      assert.equal(params.permissionMode, "read-only");
      resume = params.sessionId;
      respond();
    } else if (method === "session/working-directory/set") {
      assert.equal(params.sessionId, resume);
      directory = realpathSync(params.path);
      assert.equal(directory, process.cwd());
      respond({ cwd: directory });
    } else if (method === "session/prompt") {
      sessionId = params.sessionId;
      const text = params.contentBlocks[0].text;
      if (resume) assert.equal(sessionId, resume);
      if (text === "check") {
        assert.equal(model, "test-model");
        assert.equal(patch("system-prompt").config.personaPrefix, "fresh prompt");
        assert.ok(patch("tool-fs").disabled && patch("tool-fs-search").disabled);
      } else assert.deepEqual(patch("tool-fs").config, { write: false, edit: false, applyPatch: false });
      event("turn/start", {});
      respond({ messageId: "m1" });
      if (text === "tool" || text === "hold") {
        event("tool/call", { callId: "call", name: "read", arguments: secret });
        if (text === "hold") { hold(); break; }
        event("tool/result", { message: { toolCallId: "call", isError: true, content: secret } });
      }
      const assistant = content => ({
        role: "assistant", source: { kind: "model" }, content: [
          { type: "thinking", text: secret }, { type: "text", text: content },
        ],
      });
      if (text !== "missing") {
        const usage = text === "tool" ? { inputTokens: 7, outputTokens: 3, cacheReadTokens: 2, other: secret } : undefined;
        if (text === "cwd" && resume) assert.equal(directory, process.cwd());
        const answer = text === "cwd" ? process.cwd() : text === "selection" ? JSON.stringify([model, effort, !!resume]) : resume ? "continued" : "ok";
        event("assistant/message", { message: assistant(answer), usage });
      }
      event("assistant/message", { message: assistant(secret) }, "stale");
      event("assistant/message", { message: assistant(secret), turn: 0 });
      event("turn/end", { reason: { kind: text === "fail" || text === "truncated" ? "error" : "completed", error: secret } });
    } else if (method === "session/wait" || method === "shutdown") respond();
    else assert.fail("Unexpected method");
  }
}
