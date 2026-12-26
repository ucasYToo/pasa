import assert from "node:assert/strict";
import { test } from "node:test";
import { ShadowInbox } from "@pasa/core";
import { launch, mockClaude } from "./web-host.mjs";

const script = `
const event = input.startsWith("{") ? JSON.parse(input) : {};
let result = "我上线了。";
if (event.request === "看一下花园") result = JSON.stringify({ note: "[!important] 今天有雨" });
else if (event.request) result = JSON.stringify({ note: event.recent.length ? "混入展示历史" : "没有旧消息" });
else if (event.note) result = "记得带伞。";
else if (userText) result = system.includes("NEW_STYLE") ? "新语气" : "收到。";
`;

function projection({ messages, shadowTurns, shadowInbox, shadowNotes, paInputs }) {
  return { messages, shadowTurns, shadowInbox, shadowNotes, paInputs };
}

test("applying settings retains the Web and Shadow views without replaying them to the new host", async t => {
  const cwd = await mockClaude(t, script);
  const app = await launch(cwd, t.signal);
  try {
    await app.state(s => s.messages.some(m => m.kind === "startup"));
    const first = { id: "first", text: "看一下花园" };
    await app.api("messages", first, 202);
    const state = await app.state(s => s.messages.some(m => m.text === "记得带伞。") && !s.shadowInbox.active);
    assert.equal(state.shadowTurns[0].important, true);
    assert.equal(state.shadowNotes[0].text, "今天有雨");
    assert.equal(state.paInputs[0].text, "今天有雨");
    const { settings } = await app.api("settings");
    await app.api("settings", { ...settings, paPrompt: "NEW_STYLE" });
    await app.apply();
    await app.api("messages", first, 202);
    assert.deepEqual(projection(await app.api("state")), projection(state));
    await app.api("messages", { id: "second", text: "下午呢" }, 202);
    const after = await app.state(s => s.messages.some(m => m.text === "新语气") && !s.shadowInbox.active);
    assert.equal(after.shadowInbox.received, state.shadowInbox.received + 2);
    assert.deepEqual(after.shadowNotes.map(n => n.text), ["今天有雨", "没有旧消息"]);
    assert.equal(after.shadowTurns.length, 2);
    await app.apply();
    assert.deepEqual(projection(await app.api("state")), projection(after));

    // Slash commands exercise the Web projection without running a model.
    for (let i = 0; i <= 150; i++) await app.api("messages", { id: "list-" + i, text: "/jobs" }, 202);
    await app.state(s => s.messages.some(m => m.replyTo === "list-150"));
    await app.apply();
    const bounded = await app.api("state");
    assert.equal(bounded.messages.length, 300);
    assert.equal(bounded.messages[0].id, "list-1");
    assert.equal(bounded.messages.at(-1).replyTo, "list-150");
  } finally { await app.stop(); }

  const restart = await launch(cwd, t.signal);
  try {
    const state = await restart.state(s => s.messages.some(m => m.kind === "startup"));
    assert.equal(state.messages.length, 1);
    assert.equal(state.shadowInbox.received, 1);
    assert.deepEqual([state.shadowNotes, state.paInputs, state.shadowTurns], [[], [], []]);
  } finally { await restart.stop(); }
});

test("restored Shadow views stay bounded and separate from live inference", async () => {
  let inbox = new ShadowInbox();
  for (let i = 0; i <= 300; i++) {
    if (i === 300) {
      inbox = new ShadowInbox(undefined, inbox.snapshot());
      assert.equal(inbox.note("299"), undefined);
      assert.deepEqual(inbox.exchange("299"), []);
    }
    const traceId = String(i);
    const span = { traceId, spanId: traceId, occurredAt: i };
    inbox.receive("user", traceId, traceId);
    const chat = inbox.turn("observe", "消息", traceId);
    chat.open(span);
    chat.complete("已阅");
    inbox.input({ ...span, kind: "brief", text: traceId });
    inbox.observe(traceId, Promise.resolve(traceId));
    await inbox.idle();
  }
  const { shadowTurns, paInputs, shadowNotes, shadowInbox } = inbox.snapshot();
  assert.equal(shadowInbox.byRole.user, 301);
  for (const [rows, count] of [[shadowTurns, 300], [paInputs, 100], [shadowNotes, 50]]) {
    assert.equal(rows.length, count);
    assert.equal(rows[0].traceId, String(301 - count));
  }
  inbox.newConversation();
  assert.deepEqual(inbox.snapshot().shadowNotes, []);
  assert.deepEqual(inbox.snapshot().paInputs, []);
  assert.equal(inbox.snapshot().shadowInbox.lastAt, null);
});
