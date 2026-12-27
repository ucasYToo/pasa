#!/usr/bin/env node
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const notify = (method, params) => send({ method, params });
const active = new Map();
const instructions = new Map();
const directories = new Map();
const sandboxes = new Map();
const occupied = new Map();
const lifecycle = { resumed: [], forked: [], unsubscribed: [] };
const writerConflict = id => `thread ${id} already has an active writer`;
let initialized = false;
let threads = 0;
let turns = 0;

function finish(threadId, status, error = null) {
  const turn = active.get(threadId);
  clearTimeout(turn.timer);
  active.delete(threadId);
  notify("turn/completed", { threadId, turn: { id: turn.id, status, error } });
}

function jsonAnswer(threadId, turnId, data) {
  notify("item/completed", {
    threadId, turnId, item: { type: "agentMessage", phase: "final_answer", text: JSON.stringify(data) },
  });
  finish(threadId, "completed");
}

function start(threadId, text, turnId, { model, effort }) {
  const turn = { id: turnId, text };
  active.set(threadId, turn);
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
  if (text === "exit") process.exit(7);
  if (text === "disallowed-tool") {
    notify("item/started", { threadId, turnId, item: { id: "1", type: "mcpToolCall", tool: "lookup" } });
    return; // The host must interrupt the turn.
  }
  if (text === "named-tools") {
    const items = [
      { id: "1", type: "mcpToolCall", tool: "lookup_document", server: "PRIVATE_SERVICE", arguments: "PRIVATE_BODY" },
      { id: "2", type: "commandExecution", command: "cat PRIVATE_FILE", aggregatedOutput: "PRIVATE_DATA" },
      { id: "3", type: "dynamicToolCall", tool: "get_status", namespace: "PRIVATE_SPACE" },
      { id: "4", type: "mcpToolCall", tool: "https://PRIVATE_SERVICE/" },
      { id: "5", type: "dynamicToolCall" },
    ];
    for (const item of items) {
      notify("item/started", { threadId, turnId, item });
      notify("item/completed", { threadId, turnId, item });
    }
    return finish(threadId, "completed");
  }
  if (text === "fail") return finish(threadId, "failed", { message: "scripted failure" });
  const system = instructions.get(threadId) ?? "";
  if (text === "writer-conflict-after-start") return finish(threadId, "failed", { message: writerConflict(threadId) });
  if (text === "writer-probe") return jsonAnswer(threadId, turnId, { threadId, system, turns });
  if (text === "cwd-probe") return jsonAnswer(threadId, turnId, { cwd: directories.get(threadId), base: process.cwd(), pid: process.pid });
  if (text === "sandbox-probe") return jsonAnswer(threadId, turnId, sandboxes.get(threadId));
  if (text === "lifecycle") return jsonAnswer(threadId, turnId, { ...lifecycle, model, effort });
  if (text.startsWith("【内部事件】\n")) {
    const [, body, marker, ...instructions] = text.split("\n");
    assert.equal(marker, "【本轮输出要求】");
    const directive = instructions.join("\n");
    const input = JSON.parse(body);
    if (system.includes("影子 Shadow")) {
      if (input.snapshot) return jsonAnswer(threadId, turnId, { note: "" });
      if (typeof input.request === "string") return jsonAnswer(threadId, turnId, { note: "" });
      assert.match(directive, /这是任务结束复核/);
      assert.equal(typeof input.workerResult, "string");
      return jsonAnswer(threadId, turnId, { outcome: "done", text: "reviewed " + input.goal });
    }
    assert.match(directive, /与用户沟通的主助手/);
    assert.match(system, /PASA_ACTIONS_V2/);
    assert.equal(input.shadowReview?.text, "reviewed " + input.goal);
    return jsonAnswer(threadId, turnId, { outcome: "done", text: "核对结果：" + input.workerResult });
  }
  if (text.endsWith("\n<user-message>/job hold</user-message>")) {
    assert.match(system, /PASA_ACTIONS_V2/);
    assert.match(text, /PINE42|中文/);
    const answer = "我去安排。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({ jobs: [{ id: 1, goal: "hold" }] }) + "\n<<<END_PASA_ACTIONS>>>";
    notify("item/completed", {threadId, turnId, item: { type: "agentMessage", phase: "final_answer", text: answer }});
    return finish(threadId, "completed");
  }
  if (text === "delegate two" || text.endsWith("\n<user-message>delegate two</user-message>")) {
    assert.match(instructions.get(threadId), /PASA_ACTIONS_V2/);
    const answer = [
      "I received both tasks.", "<<<PASA_ACTIONS_V1>>>",
      '{"jobs":[{"key":"one","goal":"alpha"},{"key":"two","goal":"beta"}]}',
      "<<<END_PASA_ACTIONS>>>",
    ].join("\n");
    notify("item/agentMessage/delta", { threadId, turnId, delta: answer });
    notify("item/completed", {
      threadId, turnId, item: { type: "agentMessage", phase: "final_answer", text: answer },
    });
    return finish(threadId, "completed");
  }
  if (text.startsWith("structured-")) {
    const item = { type: "agentMessage", phase: "final_answer", text: "untrusted" };
    const answer = { ...item, text: `answer for ${instructions.get(threadId)}` };
    notify("item/agentMessage/delta", { threadId, turnId, delta: "streamed" });
    if (text !== "structured-no-final") notify("item/completed", { threadId, turnId, item: answer });
    notify("item/started", { threadId, turnId, item });
    notify("item/completed", { threadId: "other", turnId, item });
    notify("item/completed", { threadId, turnId: "stale", turn: { id: turnId }, item });
    notify("item/completed", { threadId, turnId, item: { ...item, phase: "commentary" } });
    notify("item/completed", { threadId, turnId, item: { ...item, type: "mcpToolCall" } });
    if (text === "structured-interrupted") return finish(threadId, "interrupted");
    if (text === "structured-failed") return finish(threadId, "failed", { message: "turn failed" });
    return finish(threadId, "completed");
  }
  if (text === "foreground") {
    const background = [...active.keys()].find((id) => id !== threadId);
    assert.ok(background, "two concurrent threads in the same process");
    notify("item/agentMessage/delta", { threadId: background, turnId, delta: "foreign" });
    notify("turn/completed", { threadId, turn: { id: "stale", status: "interrupted" } });
  }
  notify("item/agentMessage/delta", { threadId, turnId, delta: text });
  if (["hold", "no-completion", "complete-first", "interrupt-error"].includes(text)) return;
  // Give the shared testkit's consumer time to abort after the first chunk.
  turn.timer = setTimeout(() => finish(threadId, "completed"), text === "Pasa contract test" ? 200 : 0);
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === "initialize") {
    reply({ userAgent: "codex-mock" });
  } else if (method === "initialized") {
    initialized = true;
  } else if (method === "config/read") {
    assert.ok(initialized && isAbsolute(params.cwd));
    assert.equal(params.includeLayers, false);
    reply({ config: { mcp_servers: { sample: { args: ["PRIVATE"] }, secondary: { enabled: true } } } });
  } else if (method === "model/list") {
    assert.ok(initialized);
    if (!params.cursor) {
      reply({ data: [
        { model: "demo-alpha", displayName: "Demo A", isDefault: true, defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
        { model: "hidden-demo", hidden: true },
      ], nextCursor: "second" });
    } else {
      assert.equal(params.cursor, "second");
      reply({ data: [{ model: "demo-beta", defaultReasoningEffort: "low",
        supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "custom" }] }], nextCursor: null });
    }
  } else if (method === "thread/start" || method === "thread/resume" || method === "thread/fork") {
    assert.ok(initialized);
    assert.equal(params.model, undefined);
    assert.equal(params.effort, undefined);
    assert.ok(isAbsolute(params.cwd));
    const write = params.sandbox === "workspace-write";
    if (write) {
      assert.notEqual(method, "thread/fork");
      assert.ok(!params.ephemeral);
      assert.deepEqual(params.config.sandbox_workspace_write, { network_access: false, writable_roots: [] });
    } else assert.equal(params.sandbox, "read-only");
    assert.equal(params.approvalPolicy, "never");
    if (params.config?.features?.shell_tool === false || /影子 Shadow|与用户沟通的主助手/.test(params.developerInstructions ?? "")) {
      assert.equal(params.sandbox, "read-only");
      assert.equal(params.config.web_search, "disabled");
      assert.deepEqual(params.config.mcp_servers, { sample: { enabled: false }, secondary: { enabled: false } });
      assert.equal(params.config.project_doc_max_bytes, 0);
      assert.deepEqual(params.runtimeWorkspaceRoots, []);
      if (method === "thread/start") assert.deepEqual(params.environments, []);
      for (const feature of ["shell_tool", "multi_agent", "unified_exec", "hooks", "plugins", "goals", "view_image"]) {
        assert.equal(params.config.features[feature], false);
      }
    }
    let threadId = method === "thread/start" ? "thread-" + process.pid + "-" + ++threads : params.threadId;
    if (method === "thread/resume") lifecycle.resumed.push(threadId);
    if (method === "thread/resume" && threadId === "wrong-id-fixture") {
      send({ id, error: { code: -32600, message: writerConflict("another-thread") } });
      continue;
    }
    if (method === "thread/resume" && threadId.startsWith("busy-fixture-")) {
      occupied.set(threadId, params);
      send({ id, error: { code: -32600, message: writerConflict(threadId) } });
      continue;
    }
    if (method === "thread/resume" && threadId === "denied-fixture") {
      send({ id, error: { code: -32600, message: "thread access denied" } });
      continue;
    }
    let forkedFromId;
    if (method === "thread/fork") {
      lifecycle.forked.push(threadId);
      assert.deepEqual(params, occupied.get(threadId), "fork must preserve the resume request and its tool restrictions");
      assert.ok(occupied.delete(threadId));
      if (threadId === "busy-fixture-fork-error") {
        send({ id, error: { code: -32600, message: writerConflict(threadId) } });
        continue;
      }
      forkedFromId = threadId === "busy-fixture-wrong-parent" ? "another-thread" : threadId;
      if (threadId !== "busy-fixture-invalid") threadId = "fork-of-" + threadId;
    }
    instructions.set(threadId, params.developerInstructions);
    directories.set(threadId, params.cwd);
    sandboxes.set(threadId, params.sandbox);
    if (params.ephemeral) {
      assert.equal(method, "thread/start");
      assert.equal(params.config.project_doc_max_bytes, 0);
      assert.equal(params.config.features.memories, false);
    }
    const ephemeral = params.ephemeral && params.developerInstructions !== "unconfirmed";
    const writableRoots = params.developerInstructions === "unexpected-extra-root" ? ["/unrelated"] : [];
    reply({ thread: { id: threadId, forkedFromId, ephemeral }, cwd: params.cwd, approvalPolicy: params.approvalPolicy,
      sandbox: { type: write ? "workspaceWrite" : "readOnly", networkAccess: params.developerInstructions === "unsafe-network", writableRoots } });
  } else if (method === "turn/start") {
    const turnId = "turn-" + ++turns;
    const text = params.input[0].text;
    reply({ turn: { id: turnId, status: "inProgress" } });
    if (text === "silent") {
      active.set(params.threadId, { id: turnId, text });
      continue;
    }
    // Codex can acknowledge a turn before it accepts interrupts.
    setTimeout(() => start(params.threadId, text, turnId, params), text === "hold" ? 30 : 0);
  } else if (method === "turn/interrupt") {
    const turn = active.get(params.threadId);
    assert.equal(turn?.id, params.turnId);
    if (turn.text === "interrupt-error") {
      active.delete(params.threadId);
      send({ id, error: { code: -32000, message: "scripted interrupt failure" } });
    } else if (turn.text === "complete-first") {
      finish(params.threadId, "completed");
      reply({});
    } else {
      reply({});
      if (turn.text === "silent" || turn.text === "no-completion") active.delete(params.threadId);
      else finish(params.threadId, "interrupted");
    }
  } else if (method === "thread/unsubscribe") {
    if (instructions.get(params.threadId) === "exit-on-unsubscribe") process.exit(130);
    if (instructions.get(params.threadId) === "reject-unsubscribe") {
      send({ id, error: { code: -32000, message: "scripted unsubscribe failure" } });
      continue;
    }
    lifecycle.unsubscribed.push(params.threadId);
    assert.ok(!params.threadId.startsWith("busy-fixture-"), "must not touch the existing writer");
    assert.notEqual(active.get(params.threadId)?.text, "silent", "must interrupt before unsubscribing");
    reply({ status: "unsubscribed" });
  } else {
    send({ id, error: { code: -32601, message: "unexpected " + method } });
  }
}
