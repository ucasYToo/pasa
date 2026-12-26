import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { avatars } from "../packages/channel-web/public/avatars.js";
import {
  clubMembers, clubTarget, localGroups, localMatches, localPath, localTitle, panePath, sessionPage,
} from "../packages/channel-web/public/club-model.js";
import { localMessages, localView, observationState } from "../packages/channel-web/public/club-local.js";

const session = {
  runtime: "codex", origin: "external", sessionId: "test/α #2?x&y", updatedAt: 4,
  status: "waiting-input", workspace: "/work/alpha", summary: "Check UI",
};

test("links preserve runtime and arbitrary session IDs without becoming Worker routes", () => {
  for (const id of ["codex", "deepseek", "claude"]) {
    assert.equal(localPath(id), "local/" + id);
    assert.deepEqual(clubTarget("#local/" + id), { role: "local", id, key: undefined, tab: "chat" });
    for (const tab of ["chat", "trace"]) for (const key of [session.sessionId, "trace", "%2F"]) {
      const path = panePath("local", tab, id, key);
      assert.equal(path, localPath(id, key, tab));
      assert.deepEqual(clubTarget("#" + path), { role: "local", id, key, tab });
    }
  }
  assert.equal(clubTarget("#local/other/foo/trace"), undefined);
  assert.equal(clubTarget("#local/codex/%XX"), undefined);
  assert.equal(clubTarget("#local/claude/abc/settings").tab, "chat");
  assert.equal(clubTarget("#club/codex/j1").role, "worker");
});

test("all local runtimes remain discoverable, even when observation is off", () => {
  const groups = localGroups({ observation: [{ runtime: "codex", enabled: true, pendingTrust: true }] });
  assert.deepEqual(groups.map(g => g.id), ["claude", "codex", "deepseek"]);
  assert.ok(groups.every(g => avatars.includes(g.avatar) && !g.sessions.length));
  assert.equal(new Set(groups.map(g => g.avatar)).size, 3);
  assert.equal(observationState(groups[0].settings, true), "未启用观察");
  assert.equal(observationState(groups[1].settings, true), "等待信任确认");
  assert.deepEqual(localMatches(groups[2], "DSH"), []);
});

test("latest external activity per runtime and session is searchable and paged", () => {
  const others = Array.from({ length: 7 }, (_, i) => ({
    ...session, sessionId: "note-" + i, workspace: "/work/project", status: "running", updatedAt: i + 5, summary: null,
  }));
  const data = { activities: [
    ...others, session, { ...session, status: "running", updatedAt: 3 },
    { ...session, runtime: "claude" }, { ...session, sessionId: "1", origin: "pasa" },
    { ...session, sessionId: "2", origin: "worker" }, { ...session, sessionId: "3", origin: "unknown" },
  ], jobs: [], messages: [] };
  const [claude, codex] = localGroups(data);
  assert.equal(claude.sessions.length, 1);
  assert.equal(codex.running, 7);
  assert.deepEqual(codex.sessions, [...others].reverse().concat(session));
  assert.equal(localTitle(codex.sessions[0]), "project · note-6");
  assert.equal(localTitle({ ...session, summary: null, sessionId: "session-123456789" }), "alpha · 456789");
  assert.equal(localTitle(session), "Check UI");
  for (const q of ["α #2", "check ui", "/ALPHA"]) assert.deepEqual(localMatches(codex, q), [session]);
  assert.equal(localMatches(codex, "unrelated"), undefined);
  assert.equal(sessionPage(codex.sessions).length, 5);
  assert.equal(sessionPage(codex.sessions, 5, session).at(-1), session);
  assert.deepEqual(sessionPage(codex.sessions, 10), codex.sessions);
  assert.deepEqual(clubMembers({ workers: [] }, data, new Set()), []);
});

test("local chat shows only prompt submissions and final Stop replies", () => {
  const entries = [
    { kind: "SessionStart" }, { kind: "UserPromptSubmit", text: "Check" },
    { kind: "PreToolUse", role: "assistant", tool: "read" },
    { kind: "PostToolUse", role: "user", text: "tool output" },
    { kind: "Progress", role: "assistant", text: "working" },
    { kind: "Stop", role: "assistant", text: "Done" }, { kind: "SessionEnd" },
  ];
  assert.deepEqual(localMessages(entries), [entries[1], entries[5]]);
});

// A tiny text fixture exercises the actual projection and fetch lifecycle.
function pane() {
  const el = (tag, cls, ...children) => ({
    children, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0,
    querySelectorAll: () => [], setAttribute() {}, replaceChildren(...next) { this.children = next; },
    append(...next) { this.children.push(...next); },
    get text() { return this.hidden ? "" : this.children.map(c => c?.text ?? c ?? "").join(" "); },
  });
  const div = (cls, ...items) => el("div", cls, ...items);
  const root = div("test");
  return { root, show: localView(root, { el, div, hint: s => s, link: s => s, icon: s => s, portrait: () => "" }) };
}

test("local fetch is scoped and refreshed, and a late response cannot replace another session", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, options) => {
    const { resolve, promise } = Promise.withResolvers();
    requests.push({ url, signal: options.signal, send: json => resolve(Response.json(json)) });
    return promise;
  });
  const { show, root } = pane();
  const view = (runtime, updatedAt = 4) => ({
    ctx: { club: clubTarget(localPath(runtime, session.sessionId, "trace")), traces: [] },
    local: { id: runtime }, activity: { ...session, runtime, updatedAt },
  });
  show(view("codex"));
  show(view("codex"));
  assert.equal(requests.length, 1);
  const query = new URL(requests[0].url, "http://localhost").searchParams;
  assert.deepEqual(Object.fromEntries(query), { runtime: "codex", sessionId: session.sessionId });
  show(view("claude"));
  assert.equal(requests[0].signal.aborted, true);
  requests[1].send([{ id: "b", at: 2, kind: "PostToolUse", tool: "Read", detail: "Found" },
    { id: "a", at: 1, kind: "UserPromptSubmit", text: "Look up" }]);
  await tick();
  assert.match(root.text, /Look up.*Read.*Found/);
  requests[0].send([{ id: "c", at: 1, kind: "Stop", text: "stale" }]);
  await tick();
  assert.doesNotMatch(root.text, /stale/);
  show(view("claude", 5));
  requests[2].send([{ id: "d", kind: "Stop", at: 3 }]);
  await tick();
  assert.match(root.text, /未采集正文/);
  const other = view("claude", 5);
  other.ctx.traces.push({ actor: "worker", sessionId: session.sessionId, runtime: "claude", id: "worker" });
  show(other);
  assert.equal(requests.length, 3);
  other.ctx.traces.push({ actor: "external", sessionId: session.sessionId, runtime: "claude", id: "local" });
  show(other);
  requests[3].send([{ id: "e", kind: "ModelEnd", at: 4, detail: "test-model · ↑ 82 · ↓ 7" }]);
  await tick();
  assert.match(root.text, /模型完成.*test-model · ↑ 82 · ↓ 7/);
  other.local.settings = { enabled: false };
  show(other);
  assert.match(root.text, /此会话暂不可用/);
  assert.doesNotMatch(root.text, /test-model/);
  assert.equal(requests.length, 4);
  show(null);
});
