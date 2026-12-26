import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { webPlugin } from "@pasa/channel-web";
import { defaultIm } from "@pasa/channels-im";
import { assistantKey, assistantPlugin, corePlugin, createAssistantPlugin, ShadowInbox } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { channelAdapterKey, conversationStoreKey, jobStoreKey, traceStoreKey } from "@pasa/types";
import { runChannel } from "../packages/cli/dist/channel.js";
import { notificationTarget } from "../packages/cli/dist/connections.js";
import { insightPlugin } from "../packages/cli/dist/host.js";
import { LinkedHosts } from "../packages/cli/dist/linked-hosts.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { shadowSessionKey } from "../packages/cli/dist/shadow-runtime.js";
import { parseReply } from "../packages/core/dist/reply.js";
import { plugin, profile, scriptedPA } from "./fixtures.mjs";

const wx = (id, isolated = false) => ({
  id, label: "读者" + id, isolated,
  im: { ...defaultIm, channel: "wechat", ownerId: id + "@im.wechat", accountId: id + "@im.bot" },
});

test("the default has to be unambiguous and two bindings cannot compete for the same bot", () => {
  const prefs = new Preferences(profile({ id: "store-sqlite", config: { path: ":memory:" } }), true);
  const save = (connections, notifyId = "auto") => prefs.save({ ...prefs.active, connections, notifyId }).settings;
  assert.equal(notificationTarget(save([])), "web");
  assert.equal(notificationTarget(save([wx("a"), wx("b", true)])), "a");
  assert.equal(notificationTarget(save([wx("a"), wx("b")])), "web");
  assert.equal(notificationTarget(save([wx("a"), wx("b")], "b")), "b");
  assert.throws(() => save([wx("a"), wx("b", true)], "b"));
  assert.throws(() => save([wx("a"), { ...wx("a"), id: "b" }]));
  assert.throws(() => save([wx("web")]));
  assert.throws(() => save([wx("a"), wx("a")]));
});

test("a connection keeps its cursor and deduplication across an isolation change, while each PA has its own tasks", { timeout: 8000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-links-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = profile("runtime-fake-echo", "assistant", "core", "executor-local",
    { id: "store-sqlite", config: { path: join(dir, "test.sqlite") } }, { id: "channel-web", config: { port: 0 } });
  const sent = [], seen = [];
  const key = channelAdapterKey("wechat");
  let inputs;
  const adapter = plugin("channel-wechat", {
    provides: { [key]: "1.0.0" }, requires: { services: { [conversationStoreKey]: "^1.0.0" } },
    schema: { parse: config => config },
    setup(ctx, { accountId, ownerId }) {
      const instance = { channelId: "wechat", accountId };
      const store = ctx.get(conversationStoreKey);
      ctx.provide(key, {
        instance, capabilities: { replyTo: true, acknowledgements: false },
        async *receive(signal, ready) {
          seen.push(store.get("fixture-cursor") ?? null);
          ready();
          for (const id of inputs) {
            yield { id, text: "/job 文稿" + id, from: { ...instance, externalUserId: ownerId },
              address: { ...instance, conversationId: ownerId } };
            store.set("fixture-cursor", id);
          }
          if (!signal.aborted) await once(signal, "abort");
        },
        async send(_, message) { sent.push(message.replyTo); },
      });
    },
  });
  async function receive(isolated, ids) {
    inputs = ids;
    const prefs = new Preferences(source, true);
    prefs.save({ ...prefs.active, connections: [wx("rose", isolated)] });
    prefs.activate();
    const config = prefs.build();
    const catalog = [adapter, assistantPlugin, echoRuntimePlugin, corePlugin, sqliteStorePlugin, webPlugin, workersPlugin, insightPlugin];
    const kernel = new Kernel(catalog);
    const stop = new AbortController();
    const links = new LinkedHosts();
    const { activePlugins } = await kernel.start(config);
    let host;
    try {
      await links.start(kernel, config, catalog, prefs.active.connections, stop.signal);
      const ready = Promise.withResolvers();
      const finished = Promise.withResolvers();
      const count = sent.length;
      const timer = setInterval(() => { if (sent.length >= count + 2) finished.resolve(); }, 10);
      try {
        host = runChannel(kernel, activePlugins, "web", {}, stop.signal, undefined, ready.resolve, prefs, false, links);
        const url = await Promise.race([ready.promise, host]);
        await Promise.race([finished.promise, host]);
        const view = await (await fetch(url + "/api/state")).json();
        assert.deepEqual(view.messages.filter(m => m.role === "user").map(m => [m.text, !!m.isolated]),
          [["/job 文稿" + ids.at(-1), isolated]]);
        assert.ok(view.messages.every(m => !isolated || (!m.jobIds && !m.traceId)));
        return view.jobs.map(j => j.goal).sort();
      } finally { clearInterval(timer); }
    } finally {
      stop.abort();
      await host;
      await links.stop();
      await kernel.stop();
    }
  }
  assert.deepEqual(await receive(false, ["1"]), ["文稿1"]);
  assert.deepEqual(await receive(true, ["1", "2"]), ["文稿1"]);
  assert.deepEqual(await receive(false, ["2", "3"]), ["文稿1", "文稿3"]);
  assert.deepEqual(seen, [null, "1", "2"]);
  assert.deepEqual(sent, ["1", "1", "2", "2", "3", "3"]);
});

test("V2 selects only known recipients before dispatch and Shadow uses its own session provider", async t => {
  const final = recipients => "已接收。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({ recipients }) + "\n<<<END_PASA_ACTIONS>>>";
  const parse = ids => parseReply([{ type: "completed", finalAnswer: final(ids) }], "root");
  assert.deepEqual(parse(["a", "b", "a"]).recipients, ["a", "b"]);
  for (const ids of [null, [], [" "], [false], "a", ["alice@example.org"]]) assert.throws(() => parse(ids));
  const shadow = [];
  const provider = plugin("test-shadow", {
    provides: { [shadowSessionKey]: "1.1.0" },
    setup(ctx) {
      ctx.provide(shadowSessionKey, {
        runtimeId: "watcher", resumeScope: "second",
        async runTurn(input, _, options) {
          options.onOpen("shadow-thread");
          shadow.push({ input, resume: options.resumeId });
          return [{ type: "completed", finalAnswer: "[quiet]" }];
        },
      });
    },
  });
  const runtime = scriptedPA(echoRuntimePlugin, text => text === "unknown"
    ? { type: "completed", structuredReply: { version: 2, text: "收到", jobs: [{ id: 1, goal: "检查" }], recipients: ["a", "absent"] } }
    : { type: "completed", finalAnswer: final(["b", "a"]) });
  const paPlugin = createAssistantPlugin(shadowSessionKey);
  const kernel = new Kernel([paPlugin, runtime, provider, workersPlugin, corePlugin, sqliteStorePlugin, insightPlugin]);
  t.after(() => kernel.stop());
  const prefs = new Preferences(profile("assistant", "executor-local", "core", "runtime-fake-echo", "test-shadow",
    { id: "store-sqlite", config: { path: ":memory:" } }), false);
  await kernel.start(prefs.build());
  const pa = kernel.get(assistantKey);
  pa.start({ inbox: new ShadowInbox(), recipients: [{ id: "a", name: "甲" }, { id: "b", name: "乙" }],
    send: assert.fail, onError: assert.fail });
  const source = { kind: "user", channel: "微信", sender: "小雨" };
  assert.ok((await pa.receive(source, "unknown", "invalid")).dispatchError);
  assert.deepEqual(kernel.get(jobStoreKey).list(), []);
  assert.deepEqual((await pa.receive(source, "valid", "valid")).recipients, ["b", "a"]);
  await pa.idle();
  assert.equal(pa.shadowStatus().runtimeId, "watcher");
  assert.equal(shadow.length, 2);
  assert.equal(shadow[1].resume, "shadow-thread");
  assert.match(shadow[0].input, /来自小雨的微信消息/);
  const trace = kernel.get(traceStoreKey).list().filter(e => e.traceId === "valid");
  assert.ok(trace.some(e => e.actor === "shadow" && e.runtime === "watcher"));
  assert.ok(trace.some(e => e.actor === "pa" && e.runtime === "fake-echo"));
});
