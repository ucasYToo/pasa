import assert from "node:assert/strict";
import { test } from "node:test";
import { launch, mockClaude, storedTraces } from "./web-host.mjs";

// Run the real Web host and SQLite store. The only substitute is the local
// Claude-compatible executable, which checks its actual input and resume flags.
const script = String.raw`
const boot = input.includes("<startup-message>【Pasa 启动事件】") && input.endsWith("</startup-message>");
const resumed = get("--resume") === session_id;
const remembering = input.includes("PRIVATE_NOTE") && input.includes("PRIVATE_STYLE");
const isolated = !input.includes("PRIVATE_SHADOW") && !input.includes("PRIVATE_WORKER");
let result = "UNEXPECTED_CONTEXT";
if (get("--tools") === "" && isolated) {
  if (boot && !resumed && !remembering) result = "我上线啦。PRIVATE_FIRST";
  if (boot && resumed && remembering) result = "我回来啦。PRIVATE_BACK";
  if (!boot && resumed && userText === "PRIVATE_QUESTION") result = "PRIVATE_REPLY";
}
`;
const privateData = /PRIVATE_|Pasa 启动事件|PASA_ACTIONS|UNEXPECTED_CONTEXT|我上线啦|我回来啦/;

async function welcome(app, expected) {
  const state = await app.state(s => s.messages.some(m => m.kind === "startup"));
  assert.equal(state.messages.length, 1);
  const [message] = state.messages;
  assert.equal(message.text, expected);
  assert.equal(message.role, "pa");
  assert.equal(message.status, "sent");
  assert.equal(message.replyTo, undefined);
  assert.equal(state.shadowInbox.byRole.user, 0);
  assert.equal(state.shadowInbox.byRole.pa, 1);
  const traces = (await app.api("traces")).filter(e => e.traceId === message.traceId);
  assert.doesNotMatch(JSON.stringify(traces), privateData);
  const root = traces[0];
  assert.equal(root.operation, "pa.start");
  assert.equal(root.actor, "pa");
  assert.equal(root.sessionId, state.session.sessionId);
  assert.equal(root.parentSpanId, null);
  assert.ok(!traces.some(e => e.operation === "message" || e.operation === "tool"));
  const completed = traces.filter(e => e.phase === "completed");
  const index = completed.find(e => e.operation === "memory.index");
  const turn = completed.find(e => e.operation === "runtime.turn");
  assert.equal(index.parentSpanId, root.spanId);
  assert.ok(index.sequence < turn.sequence);
  assert.equal(turn.sessionId, state.session.runtimeSessionId);
  assert.equal(completed.filter(e => e.operation === "pa.start").length, 1);
  return state;
}

async function ask(app, id) {
  await app.api("messages", { id, text: "PRIVATE_QUESTION" }, 202);
  const state = await app.state(s => s.messages.some(m => m.replyTo === id && m.status === "sent"));
  assert.equal(state.messages.find(m => m.replyTo === id).text, "PRIVATE_REPLY");
  return state;
}

test("PA announces once on backend boot, reuses its thread and indexes only its own memory on restart",
  { timeout: 25_000 }, async t => {
    const cwd = await mockClaude(t, script, { reactive: false });
    const first = await launch(cwd, t.signal);
    let session;
    try {
      ({ session } = await welcome(first, "我上线啦。PRIVATE_FIRST"));
      assert.ok(session.sessionId && session.runtimeSessionId);
      for (const [scope, content] of [["pa", "PRIVATE_NOTE"], ["shadow", "PRIVATE_SHADOW"], ["worker:default", "PRIVATE_WORKER"]]) {
        await first.api("memory", { scope, path: "MEMORY.md", content, baseRevision: 0 });
      }
      await first.api("messages", { id: "remember", text: "/remember tone PRIVATE_STYLE" }, 202);
      await first.state(s => s.memory.some(m => m.value === "PRIVATE_STYLE"));
      const chatting = await ask(first, "first");
      assert.equal(chatting.session.runtimeSessionId, session.runtimeSessionId);
      assert.equal(chatting.messages.filter(m => m.kind === "startup").length, 1);
      const { settings } = await first.api("settings");
      await first.api("settings", { ...settings, paPrompt: "PRIVATE_PERSONA" });
      await first.apply();
      await ask(first, "reloaded");
      const events = await first.api("traces");
      assert.equal(events.filter(e => e.operation === "pa.start" && e.phase === "started").length, 1);
    } finally {
      await first.stop();
    }
    const next = await launch(cwd, t.signal);
    try {
      const state = await welcome(next, "我回来啦。PRIVATE_BACK");
      assert.equal(state.memoryIndex.files, 1);
      assert.equal(state.memoryIndex.preferences, 1);
      assert.equal(state.session.sessionId, session.sessionId);
      assert.equal(state.session.runtimeSessionId, session.runtimeSessionId);
      await ask(next, "again");
      const starts = (await next.api("traces")).filter(e => e.operation === "pa.start" && e.phase === "started");
      assert.equal(starts.length, 2);
      assert.notEqual(starts[0].traceId, starts[1].traceId);
    } finally {
      await next.stop();
    }
    assert.doesNotMatch(JSON.stringify(storedTraces(cwd)), privateData);
  });

test("a startup turn cannot manage settings, dispatch a task or request a Shadow lookup", { timeout: 25_000 }, async t => {
  for (const action of [
    { manage: { op: "remember", key: "tone", value: "PRIVATE_OVERRIDE" } },
    { jobs: [{ key: "work", goal: "PRIVATE_GOAL" }] },
    { shadow: { key: "lookup", question: "PRIVATE_LOOKUP" } },
  ]) {
    const invalid = "PRIVATE_GREETING\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(action) + "\n<<<END_PASA_ACTIONS>>>";
    const cwd = await mockClaude(t, script + "\nif (boot) result = " + JSON.stringify(invalid) + ";");
    const app = await launch(cwd, t.signal);
    try {
      // The next turn is submitted immediately. The host must still run startup first.
      const state = await ask(app, "next");
      assert.deepEqual([state.jobs, state.checks, state.memory], [[], [], []]);
      assert.deepEqual(state.messages.map(m => m.role), ["user", "pa"]);
      const traces = await app.api("traces");
      const startup = traces.find(e => e.operation === "pa.start" && e.phase === "failed");
      assert.ok(startup);
      assert.ok(startup.sequence < traces.find(e => e.operation === "message").sequence);
      assert.ok(!traces.some(e => ["manage", "job.dispatch", "shadow.lookup"].includes(e.operation)));
    } finally {
      await app.stop();
    }
    assert.doesNotMatch(JSON.stringify(storedTraces(cwd)), privateData);
  }
});
