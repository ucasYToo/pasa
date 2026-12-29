import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { webPlugin } from "@pasa/channel-web";
import { webhookKey } from "@pasa/channel-webhook";
import { insightPlugin } from "../packages/cli/dist/host.js";
import { webhookHost } from "../packages/cli/dist/webhooks.js";
import { assistantKey, assistantPlugin, corePlugin } from "@pasa/core";
import { localExecutorPlugin } from "@pasa/executor-local";
import { Kernel } from "@pasa/kernel";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { channelAdapterKey, conversationStoreKey, runtimeProviderKey } from "@pasa/types";
import { runChannel } from "../packages/cli/dist/channel.js";
import { plugin, profile, scriptedPA, userMessage } from "./fixtures.mjs";

function link(linkId, messages = [], { accountId = linkId, channelId = "wechat", label, offline, reject } = {}) {
  const instance = { channelId, accountId };
  const ownerId = "same-person";
  const sent = [];
  const adapter = {
    instance, capabilities: { replyTo: true, acknowledgements: false },
    async *receive(signal, ready, accepted) {
      if (offline) throw new Error("fixture offline");
      ready();
      for (const [id, text, externalUserId = ownerId] of messages) {
        const m = { id, text, from: { ...instance, externalUserId }, address: { ...instance, conversationId: ownerId } };
        accepted(m);
        yield m;
      }
      if (!signal.aborted) await once(signal, "abort");
    },
    async send(address, message) {
      assert.deepEqual(address, { ...instance, conversationId: ownerId });
      if (reject?.(message)) throw new Error("fixture offline");
      sent.push(message);
    },
  };
  return { id: "channel-" + channelId, config: { accountId, ownerId }, linkId, label, adapter, sent };
}

async function start(t, { primary, db = ":memory:", runtime = streamRuntimePlugin, initial = false, prefs, ...routing }) {
  const plugins = [assistantPlugin, corePlugin, localExecutorPlugin, sqliteStorePlugin, runtime];
  if (routing.hooks) plugins.push(routing.hooks.plugin, insightPlugin);
  if (!routing.mirror) plugins.push(webPlugin);
  if (primary) {
    const key = channelAdapterKey(primary.adapter.instance.channelId);
    plugins.push(plugin(primary.id, { provides: { [key]: "1.0.0" }, setup: ctx => ctx.provide(key, primary.adapter) }));
  }
  const kernel = new Kernel(plugins);
  const { activePlugins } = await kernel.start(profile(...plugins.map(({ manifest: { id } }) =>
    id === "store-sqlite" ? { id, config: { path: db } } : id === "channel-web" ? { id, config: { port: 0 } } : id)));
  const stop = new AbortController();
  const address = Promise.withResolvers();
  const host = runChannel(kernel, activePlugins, primary?.adapter.instance.channelId ?? "web", primary?.config,
    stop.signal, undefined, address.resolve, prefs, initial, routing);
  async function close() {
    if (stop.signal.aborted) return;
    stop.abort();
    try { await host; } finally { await kernel.stop(); }
  }
  t.after(close);
  const url = !routing.mirror && await Promise.race([address.promise, host]);
  async function state(ready) {
    for (let i = 0; i < 150; i++) {
      const snapshot = await (await fetch(url + "/api/state")).json();
      if (ready(snapshot)) return snapshot;
      await wait(15);
    }
    assert.fail("Timed out waiting for channel delivery");
  }
  return { kernel, close, url, state };
}

async function post(url, id, text) {
  const response = await fetch(url + "/api/messages", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, text }),
  });
  assert.equal(response.status, 202);
}

test("Webhook delivery targets only saved accounts and records failed sends without fallback", async t => {
  const other = link("elsewhere");
  const target = link("team");
  const offline = link("offline", [], { reject: () => true });
  const { state, kernel } = await start(t, { hooks: webhookHost(":memory:"), extraChannels: [other, target, offline] });
  const hooks = kernel.get(webhookKey);
  const { id } = hooks.manage({ action: "save", hook: {
    name: "Team build", prompt: "Read status", recipients: ["team", "offline"],
  } });
  const request = hooks.manage({ action: "test", id });
  const final = await state(s => s.messages.length === 2 && hooks.snapshot().events.find(r => r.id === request.eventId)?.status === "failed");
  assert.equal(other.sent.length, 0);
  assert.equal(target.sent.length, 1);
  assert.match(target.sent[0].text, /webhook/i);
  assert.equal(final.jobs.length, 0);
  assert.deepEqual(final.messages.map(row => [row.linkId, row.status]).sort(), [["offline", "failed"], ["team", "sent"]]);
  assert.equal(final.messages.filter(row => row.kind === "webhook" && row.role === "pa").length, 2);
});

test("shared PA routes equal IDs to the right WeChat, IM command and Web even with a disconnected endpoint", async t => {
  const a = link("wx-a", [["1", "/job alpha"], ["1", "/job duplicate"], ["2", "/help"]], { label: "小蓝" });
  const b = link("wx-b", [["1", "/job beta"], ["2", "foreign", "stranger"], ["3", "hi"]], { label: "小白" });
  const tg = link("tg", [["1", "/job gamma"]], { channelId: "telegram" });
  const offline = link("wx-c", [], { offline: true });
  const { state, url } = await start(t, { primary: tg, extraChannels: [tg, a, b, offline], mirrorStatuses: () => ({ solo: "listening" }) });
  await post(url, "1", "/job web");
  const snapshot = await state(s => s.jobs.length === 4 && s.jobs.every(j => j.deliveredAt) && b.sent.length === 3);
  assert.deepEqual(snapshot.imStatuses, { primary: "listening", "wx-a": "listening", "wx-b": "listening", "wx-c": "error", solo: "listening" });
  assert.equal(snapshot.imStatus, "listening");
  assert.equal(snapshot.shadowInbox.byRole.user, 6);
  assert.doesNotMatch(JSON.stringify(snapshot.messages), /foreign|duplicate/);
  for (const [source, linkId, peer, goal, userId] of [
    [a, "wx-a", "小蓝", "alpha", "wx-a:1"], [b, "wx-b", "小白", "beta", "wx-b:1"],
    [tg, "primary", "same-person", "gamma", "telegram:1"], [null, "web", "本机", "web", "1"],
  ]) {
    const job = snapshot.jobs.find(j => j.goal === goal);
    assert.equal(job.linkId, linkId);
    const rows = snapshot.messages.filter(m => m.traceId === job.traceId);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].id, userId);
    assert.ok(rows.every(m => m.peer === peer && m.linkId === linkId));
    assert.ok(rows.slice(1).every(m => m.replyTo === userId && m.status === "sent"));
    if (source) {
      const delivered = source.sent.filter(reply => reply.replyTo === "1");
      assert.equal(delivered.length, 2);
      assert.ok(delivered.every(reply => reply.traceId === job.traceId && reply.text.endsWith("任务 " + job.id)));
    }
  }
  assert.match(a.sent.find(m => m.replyTo === "2").text, /\/help|\/jobs/);
  assert.equal(b.sent.some(m => m.replyTo === "2"), false);
  assert.match(b.sent.find(m => m.replyTo === "3").text, /来自小白的微信消息/);
});

test("a resumed PA selects WeChat recipients from each turn after adding and removing a connection", async t => {
  const temp = await mkdtemp(join(tmpdir(), "pasa-im-roster-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const db = join(temp, "state.sqlite");
  const sessions = new Map(), rosters = [], paIds = new Set(), shadow = [];
  const runtime = plugin("runtime-resident", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "resident", resumeScope: "resident:local", instructionScope: "session",
        detect: async () => ({ resume: true, interrupt: false }),
        resume: async id => sessions.get(id), // The harness retains only its original system instructions.
        async open({ instructions }) {
          const id = "session-" + sessions.size;
          sessions.set(id, {
            id, effectiveInstructions: instructions, async close() {},
            async *send({ text, trace }) {
              if (trace.actor === "shadow") {
                shadow.push(text);
                return yield { type: "completed", finalAnswer: '{"note":""}' };
              }
              paIds.add(id);
              const choices = JSON.parse(text.match(/^本轮可选收件人.*?：(\[.*\])$/m)[1]);
              const wechat = choices.filter(c => c.name.startsWith("微信"));
              rosters.push(wechat.map(c => c.id));
              const request = userMessage(text);
              if (request === "在吗") return yield { type: "completed", finalAnswer: "在呢" };
              const recipients = request === "沿用上次名单" ? rosters.at(-2)
                : wechat.filter(c => request === "通知两个微信" || c.name.endsWith("小蓝")).map(c => c.id);
              yield { type: "completed", structuredReply: { version: 2, text: request, recipients } };
            },
          });
          return sessions.get(id);
        },
      });
    },
  });
  const a = link("wx-a", [["1", "在吗"]], { label: "小蓝" });
  const b = link("wx-b", [["1", "只发给小蓝"]], { label: "小白" });
  const boot = extraChannels => start(t, { db, runtime, extraChannels, notifyId: "wx-a" });
  const first = await boot([a]);
  await first.state(() => a.sent.length === 1);
  await first.close();

  const both = await boot([a, b]);
  await both.state(() => a.sent.length === 2);
  await post(both.url, "1", "通知两个微信");
  await both.state(() => a.sent.length === 3 && b.sent.length === 1);
  await both.close();

  const removed = await boot([a]);
  await post(removed.url, "2", "沿用上次名单");
  await removed.state(s => s.messages.some(m => m.status === "failed" && m.channel === "web"));
  await removed.close();
  assert.equal(paIds.size, 1);
  assert.deepEqual(rosters, [["wx-a"], ["wx-a", "wx-b"], ["wx-a", "wx-b"], ["wx-a"]]);
  assert.deepEqual(a.sent.map(m => [m.text, m.replyTo]), [["在呢", "1"], ["只发给小蓝", undefined], ["通知两个微信", undefined]]);
  assert.deepEqual(b.sent.map(m => m.text), ["通知两个微信"]);
  assert.equal(shadow.length, 4);
  assert.doesNotMatch(shadow.join(""), /本轮可选收件人|wx-a|wx-b/);
});

const multi = scriptedPA(streamRuntimePlugin, text => {
  if (!text.startsWith("/job ")) return;
  const goal = text.slice(5);
  return { type: "completed", structuredReply: {
    version: 2, text: goal === "quiet" ? "[quiet] 记下来了" : "我接下了。", jobs: [{ id: 1, goal }],
    recipients: ["wx-a", "wx-b"],
  } };
});

test("PA multi-delivery retries only the unsent report, even after an alias is reassigned", async t => {
  const temp = await mkdtemp(join(tmpdir(), "pasa-im-route-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const db = join(temp, "test.sqlite");
  const a = link("wx-a", [["11", "/job test"]]);
  const b = link("wx-b", [], { reject: message => message.text.includes("没能核对出结论") });
  const app = await start(t, { db, runtime: multi, extraChannels: [a, b] });
  const first = await app.state(s => s.messages.some(m => m.kind === "report" && m.status === "failed"));
  assert.equal(first.jobs[0].deliveredAt, null);
  assert.equal(first.shadowInbox.byRole.pa, 2);
  assert.equal(first.messages.length, 5);
  assert.deepEqual(a.sent.map(m => m.replyTo), ["11", "11"]);
  assert.deepEqual(b.sent.map(m => m.replyTo), [undefined]);
  assert.deepEqual(first.messages.filter(m => m.linkId === "wx-b").map(m => m.status), ["sent", "failed"]);
  await app.close();

  const replacement = link("wx-b", [], { accountId: "unrelated" });
  const other = await start(t, { db, extraChannels: [a, replacement], notifyId: "wx-b" });
  await other.kernel.get(assistantKey).idle();
  assert.equal(replacement.sent.length, 0, "must not redirect an old report to a new owner");
  assert.equal(a.sent.length, 2, "do not resend a successful report or rerun a duplicate incoming message");
  await other.close();

  const renamed = link("renamed", [], { accountId: "wx-b" });
  const restored = await start(t, { db, extraChannels: [a, renamed], notifyId: "wx-a" });
  const final = await restored.state(s => s.jobs[0]?.deliveredAt);
  assert.equal(final.jobs.length, 1);
  assert.equal(a.sent.length, 2);
  assert.equal(renamed.sent.length, 1);
  assert.equal(renamed.sent[0].replyTo, undefined);
  assert.equal(renamed.sent[0].text, a.sent[1].text);
});

test("a quiet PA dispatch records the selected recipients for the later report, and only the sender gets replyTo", async t => {
  const a = link("wx-a", [["11", "/job quiet"]]);
  const b = link("wx-b");
  const { state } = await start(t, { runtime: multi, extraChannels: [a, b] });
  const result = await state(s => s.jobs[0]?.deliveredAt);
  assert.equal(result.messages.filter(m => m.quiet && m.kind === "dispatch").length, 2);
  assert.deepEqual(a.sent.map(m => m.replyTo), ["11"]);
  assert.deepEqual(b.sent.map(m => m.replyTo), [undefined]);
  assert.equal(a.sent[0].text, b.sent[0].text);
});

test("an isolated IM mirrors messages only, no trace, job references or cross-delivery", { timeout: 5000 }, async t => {
  const primary = link("solo", [["11", "/job test"]]);
  const rows = [], statuses = [];
  const report = Promise.withResolvers();
  await start(t, { primary, mirror: {
    linkId: "solo", label: "单独",
    record(row) {
      rows.push(row);
      if (row.kind === "report" && row.status === "sent") report.resolve();
    },
    status: s => statuses.push(s),
  } });
  await report.promise;
  assert.deepEqual(statuses, ["connecting", "listening"]);
  assert.deepEqual(primary.sent.map(m => m.replyTo), ["11", "11"]);
  assert.ok(rows.every(m => m.peer === "单独" && m.linkId === "solo" && !m.jobIds && !m.traceId));
  assert.equal(rows[0].id, "solo:11");
  assert.equal(rows.at(-1).replyTo, "solo:11");
});

function greeting(recipients) {
  return plugin("runtime-greeting", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "greeting",
        async detect() { return { interrupt: false, resume: false }; },
        async open() {
          return {
            id: "fixture", close: async () => {},
            async *send() {
              yield recipients
                ? { type: "completed", structuredReply: { version: 2, text: "我上线了。", recipients } }
                : { type: "completed", finalAnswer: "我上线了。" };
            },
          };
        },
      });
    },
  });
}

test("startup uses the selected connection, falls back only to Web and /new follows its own source", async t => {
  for (const [notifyId, expected] of [[undefined, "primary"], ["wx-b", "wx-b"], ["web", "web"], ["missing", "web"]]) {
    const primary = link("wx-a"), second = link("wx-b");
    const app = await start(t, { primary, initial: true, runtime: greeting(), extraChannels: [second], notifyId });
    const result = await app.state(s => s.messages.some(m => m.kind === "startup" && m.status === "sent"));
    assert.equal(result.messages[0].linkId, expected);
    assert.equal(primary.sent.length, Number(expected === "primary"));
    assert.equal(second.sent.length, Number(expected === "wx-b"));
    await app.close();
  }
  const primary = link("wx-a"), second = link("wx-b", [["42", "/new"]]);
  const app = await start(t, { primary, runtime: greeting(), extraChannels: [second], notifyId: "primary" });
  await app.state(s => s.messages.some(m => m.kind === "startup" && m.status === "sent"));
  assert.equal(primary.sent.length, 0);
  assert.deepEqual(second.sent.map(m => m.replyTo), ["42", "42"]);
});

test("legacy route and web markers recover each old report to the original channel", async t => {
  for (const web of [true, false]) {
    const temp = await mkdtemp(join(tmpdir(), "pasa-im-legacy-"));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const db = join(temp, "state.sqlite");
    const app = await start(t, {
      db, primary: link("wx-a", [["35", "/job old"]], { reject: m => m.text.includes("没能核对出结论") }),
    });
    const { jobs: [job] } = await app.state(s => s.messages.some(m => m.kind === "report" && m.status === "failed"));
    const routes = app.kernel.get(conversationStoreKey);
    routes.clear("endpoint:" + job.traceId);
    routes.set("route:" + job.traceId, "35");
    if (web) routes.set("web:" + job.traceId, "1");
    await app.close();
    const primary = link("wx-a"), other = link("wx-b");
    const restored = await start(t, { db, primary, extraChannels: [other], notifyId: "wx-b" });
    const final = await restored.state(s => s.jobs[0]?.deliveredAt);
    assert.equal(other.sent.length, 0);
    assert.equal(primary.sent.length, Number(!web));
    assert.equal(final.messages[0].replyTo, web ? "35" : "wechat:35");
    assert.equal(final.jobs[0].channel, web ? "web" : "wechat");
    await restored.close();
  }
});

test("a slow startup recipient does not delay the others, and Shadow sees one PA message", async t => {
  const primary = link("wx-a");
  const b = link("wx-b");
  const hold = Promise.withResolvers();
  const send = primary.adapter.send;
  primary.adapter.send = async (...args) => { await hold.promise; await send(...args); };
  const app = await start(t, {
    primary, extraChannels: [b], initial: true, runtime: greeting(["primary", "wx-b", "web", "wx-b"]), notifyId: "web",
  });
  try {
    const snapshot = await app.state(s => s.messages.filter(m => m.status === "sent").length === 2);
    assert.equal(snapshot.messages.length, 3);
    assert.equal(snapshot.messages.find(m => m.linkId === "primary").status, "pending");
    assert.equal(b.sent.length, 1);
    assert.equal(snapshot.shadowInbox.byRole.pa, 1);
  } finally {
    hold.resolve();
  }
  await app.state(s => s.messages.every(m => m.status === "sent"));
  assert.equal(primary.sent.length, 1);
  assert.equal(primary.sent[0].replyTo, undefined);
});

test("scheduled work keeps the configured recipients through a quiet dispatch and honors a PA override", async t => {
  for (const override of [false, true]) {
    const a = link("wx-a"), b = link("wx-b");
    const runtime = scriptedPA(streamRuntimePlugin, text => {
      if (!text.endsWith("\n<scheduled-message>巡查</scheduled-message>")) return;
      return { type: "completed", structuredReply: {
        version: 2, text: "[quiet] 我来安排。", jobs: [{ id: 1, goal: "检查" }], ...(override && { recipients: ["wx-a"] }),
      } };
    });
    const prefs = { active: { schedules: [{
      id: "daily", enabled: true, days: [1, 2, 3, 4, 5, 6, 7], time: "00:00", until: "23:59", intervalMinutes: 1,
      notification: "always", prompt: "巡查", recipients: ["wx-a", "wx-b"],
    }] } };
    const app = await start(t, { runtime, prefs, extraChannels: [a, b], notifyId: "web" });
    const snapshot = await app.state(s => s.jobs[0]?.deliveredAt);
    assert.equal(a.sent.length, 1);
    assert.equal(b.sent.length, Number(!override));
    assert.equal(a.sent[0].replyTo, undefined);
    assert.ok(snapshot.messages.every(m => m.kind === "schedule" && m.quiet || m.kind === "report"));
    assert.deepEqual(snapshot.messages.filter(m => m.kind === "report").map(m => m.linkId).sort(),
      override ? ["wx-a"] : ["wx-a", "wx-b"]);
    await app.close();
  }
});
