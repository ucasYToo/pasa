import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assistantPlugin, corePlugin, sessionEvent, sessionServiceKey } from "@pasa/core";
import { webPlugin } from "@pasa/channel-web";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { runtimeProviderKey } from "@pasa/types";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { paTimeline } from "../packages/channel-web/public/admin.js";
import { runChannel } from "../packages/cli/dist/channel.js";
import { plugin, profile } from "./fixtures.mjs";

const dispatch = '我来安排。\n<<<PASA_ACTIONS_V2>>>\n{"jobs":[{"id":1,"workerId":"editor","goal":"改写标题"}]}\n<<<END_PASA_ACTIONS>>>';

async function localHost(t, path = ':memory:') {
  const received = new Map(), bus = [];
  const create = (id, options) => ({
    id, async close() {},
    async *send(turn) {
      const { actor, jobId } = turn.trace;
      const answer = actor === "shadow" ? (jobId ? '{"outcome":"done","text":"已核对"}' : '{"note":""}')
        : jobId ? '{"outcome":"done","text":"写好了。"}' : dispatch;
      assert.equal(options.inspector, undefined);
      received.set(turn.id, { instructions: options.instructions, input: turn.text, output: answer, actor });
      yield { type: "text", text: "discarded-preview" };
      yield { type: "completed", finalAnswer: answer };
    },
  });
  const runtime = plugin("local-inspection", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.on(sessionEvent, e => { bus.push(e); });
      ctx.provide(runtimeProviderKey, {
        id: "local-mock", resumeScope: "test", detect: async () => ({ resume: true, interrupt: false }),
        open: async options => create(randomUUID(), options),
        resume: async (id, options) => create(id, options),
        releaseMain: async () => {},
      });
    },
  });
  const kernel = new Kernel([webPlugin, assistantPlugin, corePlugin, workersPlugin, sqliteStorePlugin, runtime]);
  const editor = { id: "editor", name: "编辑", instructions: "editor-directive", runtime: "fake-echo", cwd: "", timeoutMs: 0 };
  const { activePlugins } = await kernel.start(profile(
    { id: "channel-web", config: { port: 0 } }, "core", "local-inspection",
    { id: "assistant", config: { paPrompt: "pa-directive", shadowPrompt: "shadow-directive" } },
    { id: "executor-workers", config: { workers: [editor], defaultWorker: editor.id } },
    { id: "store-sqlite", config: { path } },
  ));
  const ready = Promise.withResolvers();
  const stop = new AbortController();
  const host = runChannel(kernel, activePlugins, "web", {}, stop.signal, undefined, ready.resolve, undefined, false);
  const close = async () => {
    if (stop.signal.aborted) return;
    stop.abort();
    await host;
    await kernel.stop();
  };
  t.after(close);
  const origin = await ready.promise;
  function post(path, body, referrer = origin) {
    return fetch(origin + "/api/" + path, {
      method: "POST", headers: { "content-type": "application/json", ...(referrer && { origin: referrer }) },
      body: JSON.stringify(body),
    });
  }
  const get = path => fetch(origin + "/api/" + path);
  async function read({ traceId, spanId }) {
    const res = await post("debug", { action: "read", traceId, spanId });
    assert.equal(res.status, 200);
    return (await res.json()).turn;
  }
  return { sessions: kernel.get(sessionServiceKey), get, post, bus, received, read, close };
}

test("One instance switch binds PA, Shadow and independent Worker to exact runtime spans", async t => {
  const { sessions, get, post, received, bus, read } = await localHost(t);
  const enable = { action: "set", enabled: true };
  assert.equal(sessions.inspector, undefined);
  assert.equal((await get("debug")).status, 404);
  assert.equal((await post("debug", enable, null)).status, 403);
  assert.equal((await post("debug", enable, "http://other.invalid")).status, 403);
  assert.equal((await post("debug?token=bad", enable)).status, 403);
  assert.equal((await post("debug", { ...enable, enabled: "true" })).status, 400);
  assert.equal((await post("debug", { action: "read" })).status, 400);
  assert.equal(sessions.inspector, undefined);
  const start = await post("debug", enable);
  assert.equal(start.headers.get("cache-control"), "no-store");
  assert.deepEqual(await start.json(), { enabled: true, persistent: false });
  assert.equal(typeof sessions.inspector, "function");
  assert.equal((await post("messages", { id: "demo", text: "帮我拟个标题" })).status, 202);
  let state;
  for (let i = 0; i < 150; ++i) {
    state = await (await get("state")).json();
    if (state.jobs[0]?.deliveredAt) break;
    await delay(20);
  }
  assert.equal(state.jobs[0]?.report?.text, "写好了。");
  const traces = await (await get("traces")).json();
  const turns = traces.filter(e => e.operation === "runtime.turn" && e.phase === "started");
  const rows = await Promise.all(turns.map(read));
  assert.ok(rows.every(Boolean));
  assert.equal(await read({ ...turns[0], traceId: "another" }), null);
  assert.equal(await read({ ...turns[0], spanId: "another" }), null);
  assert.equal((await post("debug", { action: "read", traceId: turns[0].traceId, spanId: turns[0].spanId }, null)).status, 403);
  const first = rows.find(t => t.actor === "pa");
  assert.match(first.input, /来自本机的web消息/i);
  assert.match(first.input, /帮我拟个标题/);
  assert.match(first.instructions, /pa-directive/);
  assert.equal(first.output, dispatch);
  assert.equal(first.tools, "none");
  assert.ok(rows.some(t => t.actor === "shadow" && t.instructions.includes("shadow-directive")));
  assert.ok(rows.some(t => t.actor === "pa" && t.resume && t.input.includes("workerResult")));
  const worker = rows.find(t => t.actor === "worker");
  assert.equal(worker.jobId, "j1");
  assert.equal(worker.runtime, "fake-echo");
  assert.match(worker.instructions, /editor-directive/);
  assert.equal(worker.output, "echo: " + worker.input);
  assert.equal(rows.length, received.size + 1);
  for (const row of rows) {
    assert.equal(row.status, "completed");
    assert.equal(row.traceId, first.traceId);
    assert.ok(row.spanId && row.sessionId && row.durationMs >= 0);
    if (row === worker) continue;
    const { instructions, input, output, actor } = row;
    assert.deepEqual({ instructions, input, output, actor }, received.get(row.id));
  }
  assert.doesNotMatch(JSON.stringify(rows), /discarded-preview/);
  for (const ordinary of [state, await (await get("traces")).json(), bus]) {
    assert.doesNotMatch(JSON.stringify(ordinary), /pa-directive|shadow-directive|editor-directive|PASA_ACTIONS_V2|discarded-preview/);
  }
  const off = await post("debug", { action: "set", enabled: false });
  assert.deepEqual(await off.json(), { enabled: false, persistent: false });
  assert.equal(sessions.inspector, undefined);
  assert.deepEqual(await read(first), first);
});

test("A browser can close, the service can restart, and new turns are still captured before any viewer connects", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-debug-host-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "chat.sqlite");
  const first = await localHost(t, path);
  assert.deepEqual((await (await first.get("state")).json()).debug, { enabled: false, persistent: true });
  const turn = async (app, id) => {
    assert.equal((await app.post("messages", { id, text: "标题 " + id })).status, 202);
    for (let i = 0; i < 200; i++) {
      const state = await (await app.get("state")).json();
      const traceId = state.messages.find(m => m.id === id)?.traceId;
      if (traceId && state.messages.some(m => m.replyTo === id && m.role === "pa" && m.status !== "pending")
        && !state.shadowInbox.active && state.jobs.every(j => j.deliveredAt)) {
        const events = await (await app.get("traces")).json();
        const event = events.find(e => e.traceId === traceId && e.operation === "runtime.turn" && e.actor === "pa");
        if (event) return event;
      }
      await delay(20);
    }
    assert.fail("missing PA turn " + id);
  };
  const before = await turn(first, "before");
  assert.equal(await first.read(before), null);
  assert.ok((await first.post("debug", { action: "set", enabled: true })).ok);
  const during = await turn(first, "during");
  await first.close();
  const second = await localHost(t, path);
  assert.equal(typeof second.sessions.inspector, "function");
  const traces = await (await second.get("traces")).json();
  const span = traces.find(e => e.traceId === during.traceId && e.operation === "shadow.observe");
  const runtime = traces.find(e => e.parentSpanId === span.spanId && e.operation === "runtime.turn");
  const replay = { action: "observation", traceId: during.traceId, spanId: runtime.spanId };
  assert.equal((await second.post("debug", replay, null)).status, 403);
  const { turn: copy } = await (await second.post("debug", replay)).json();
  assert.equal(copy.input, "标题 during");
  assert.equal(copy.quiet, true);
  assert.deepEqual(Object.keys(copy).sort(), ["header", "input", "quiet"]);
  assert.equal((await (await second.post("debug", { ...replay, spanId: during.spanId })).json()).turn, null);
  assert.doesNotMatch(JSON.stringify(await (await second.get("state")).json()), /shadow-directive|pa-directive/);
  const after = await turn(second, "after");
  assert.match((await second.read(during)).input, /标题 during/);
  assert.match((await second.read(after)).input, /标题 after/);
  assert.equal(await second.read(before), null);
  await second.post("debug", { action: "set", enabled: false });
  assert.equal((await (await second.post("debug", replay)).json()).turn, null);
  await second.close();
  const third = await localHost(t, path);
  assert.equal(third.sessions.inspector, undefined);
  assert.equal(await third.read(await turn(third, "off")), null);
  assert.match((await third.read(during)).input, /标题 during/);
});

test("PA model usage points at its exact turn after a session change, excluding sibling actors", () => {
  const root = { traceId:"first", actor:"user", operation:"message", phase:"started", sessionId:"prior", spanId:"root", id:"r", occurredAt:1 };
  const first = { ...root, actor:"pa", operation:"runtime.turn", sessionId:"runtime-thread", spanId:"pa1", parentSpanId:"root", id:"t1", occurredAt:2 };
  const usage = { ...first, operation:"model", spanId:"child", parentSpanId:"pa1", id:"m", occurredAt:3, phase:"observed", usage:{inputTokens:3} };
  const second = { ...first, spanId:"pa2", id:"t2", occurredAt:4 };
  const events = [root, first, usage, { ...first, actor:"shadow", spanId:"shadow" }, second];
  const state = { messages:[], jobs:[], session:{sessionId:"current"} };
  assert.equal(paTimeline(state, events).length, 0);
  const rows = paTimeline(state, events, "first").filter(s => s.kind === "model");
  assert.deepEqual(rows.map(s => s.turn.spanId), ["pa2","pa1"]);
  assert.equal(rows[1].usage.inputTokens, 3);
  assert.equal(paTimeline(state, events, undefined, true).length, 3);
});
