import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { feishuPlugin, larkPlugin, telegramPlugin } from "@pasa/channels-im";
import { Kernel } from "@pasa/kernel";
import { channelAdapterKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

async function start(t, plugin, config) {
  const kernel = new Kernel([plugin]);
  const id = plugin.manifest.id;
  await kernel.start(profile({ id, config }));
  t.after(() => kernel.stop());
  const channel = kernel.get(channelAdapterKey(id.slice("channel-".length)));
  assert.equal(channel.capabilities.suggestedReplies, "text");
  assert.equal(channel.capabilities.privateOwner, true);
  return channel;
}

function mockRequests(t, response) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body, headers: options.headers });
    return Response.json(await response(url, body, options));
  });
  return calls;
}

const tokenEnv = "PASA_IM_TEST_TOKEN";
const telegram = { accountId: "123", ownerId: "456", tokenEnv };
const suggestions = [{ label: "调查", text: "继续看 j1" }];

test("Telegram polls the configured bot, accepts owner DMs and replies as text", async (t) => {
  process.env[tokenEnv] = "123:fixture";
  const channel = await start(t, telegramPlugin, telegram);
  const direct = {
    from: { id: 456, is_bot: false }, chat: { id: 456, type: "private" }, text: "派个任务", message_id: 7,
  };
  const cancel = new AbortController();
  const calls = mockRequests(t, (url, body) => {
    if (url.endsWith("/getMe")) return { ok: true, result: { id: 123, is_bot: true } };
    if (url.endsWith("/getUpdates")) return {
      ok: true,
      result: body.offset ? [
        { update_id: 5, message: direct },
        { update_id: 6, message: { ...direct, message_id: 8 } },
      ] : [
        { update_id: 1, message: { ...direct, chat: { id: 456, type: "group" } } },
        { update_id: 2, message: { ...direct, from: { id: 999, is_bot: false } } },
        { update_id: 3, message: { ...direct, chat: { id: 999, type: "private" } } },
        { update_id: 4, message: { ...direct, from: { id: 456, is_bot: true } } },
        { update_id: 5, message: direct },
      ],
    };
    return { ok: true, result: {} };
  });
  const accepted = [];
  const input = channel.receive(cancel.signal, undefined, m => accepted.push(m.id));
  const { value: first } = await input.next();
  assert.deepEqual(accepted, ["7"]);
  assert.deepEqual(first, {
    id: "7", text: "派个任务",
    from: { channelId: "telegram", accountId: "123", externalUserId: "456" },
    address: { channelId: "telegram", accountId: "123", conversationId: "456" },
  });
  assert.equal((await input.next()).value.id, "8");
  assert.deepEqual(accepted, ["7", "8"]);
  assert.equal(calls[2].body.offset, 6);
  assert.deepEqual(calls[2].body.allowed_updates, ["message"]);
  await assert.rejects(channel.send({ ...first.address, conversationId: "789" }, { text: "no" }), /address/);
  const long = "a".repeat(3499) + "😀";
  await channel.send(first.address, { replyTo: first.id, text: long, suggestedReplies: suggestions });
  assert.equal(calls.length, 5);
  assert.equal(calls[3].url, "https://api.telegram.org/bot123:fixture/sendMessage");
  assert.equal(calls[3].body.chat_id, 456);
  assert.equal(calls[3].body.reply_parameters.message_id, 7);
  assert.equal(calls[3].body.text, "a".repeat(3499));
  assert.match(calls[4].body.text, /^😀.*调查.*继续看 j1/s);
  assert.equal(calls[4].body.reply_markup, undefined);
  cancel.abort();
  assert.equal((await input.next()).done, true);
});

test("Telegram blocks account mismatches and strips secrets from transport errors", async (t) => {
  process.env[tokenEnv] = "123:fixture";
  const channel = await start(t, telegramPlugin, telegram);
  let fail = false;
  const calls = mockRequests(t, (url) => {
    if (fail) throw new Error(url);
    return { ok: true, result: { is_bot: true, id: 888 } };
  });
  const send = () => channel.send({ ...channel.instance, conversationId: "456" }, { text: "hello" });
  await assert.rejects(send, /does not match accountId/);
  fail = true;
  await assert.rejects(send, (error) => error.message === "IM service request failed" && !error.cause);
  assert.ok(calls.every(({ url }) => url.endsWith("/getMe")));
});

test("IM profiles reject plaintext credentials and require a concrete owner", () => {
  assert.throws(() => telegramPlugin.prepare({ ...telegram, token: "secret" }), /Unknown/);
  assert.throws(() => telegramPlugin.prepare({ ...telegram, ownerId: "*" }), /ownerId/);
  assert.throws(() => telegramPlugin.prepare({ ...telegram, ownerId: "9".repeat(20) }), /Telegram ID/);
  assert.throws(() => feishuPlugin.prepare({ accountId: "cli_app" }), /tenantId/);
});

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const encryption = "pasa-fixture-key";
const verification = "pasa-fixture-verification";

function envelope(data, { unsigned = false, bad = false, seconds = 0 } = {}) {
  const key = createHash("sha256").update(encryption).digest();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  const bytes = Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final()]);
  const body = JSON.stringify({ encrypt: bytes.toString("base64") });
  const timestamp = String(Math.floor(Date.now() / 1000) + seconds);
  const nonce = randomBytes(8).toString("hex");
  const signature = createHash("sha256").update(timestamp + nonce + encryption + body).digest("hex");
  return {
    method: "POST", body,
    headers: unsigned ? {} : {
      "X-Lark-Request-Timestamp": timestamp, "X-Lark-Request-Nonce": nonce,
      "X-Lark-Signature": bad ? "0".repeat(64) : signature,
    },
  };
}

for (const [id, plugin, host] of [
  ["feishu", feishuPlugin, "open.feishu.cn"], ["lark", larkPlugin, "open.larksuite.com"],
]) {
  test(`${id} verifies encrypted callbacks, isolates tenant and private owner, and replies on its own domain`, async (t) => {
    const prefix = id.toUpperCase();
    process.env[`${prefix}_APP_SECRET`] = "fixture-secret";
    process.env[`${prefix}_ENCRYPT_KEY`] = encryption;
    process.env[`${prefix}_VERIFICATION_TOKEN`] = verification;
    const port = await freePort();
    const channel = await start(t, plugin, {
      accountId: "cli_app", ownerId: "ou_me", tenantId: "tenant", conversationId: "oc_private", port,
    });
    const cancel = new AbortController();
    const accepted = [];
    const input = channel.receive(AbortSignal.any([cancel.signal, AbortSignal.timeout(5000)]), undefined, m => accepted.push(m.id));
    const first = input.next();
    const endpoint = `http://127.0.0.1:${port}/${id}`;
    const push = (data, options) => fetch(endpoint, envelope(data, options));
    const challenge = { type: "url_verification", token: verification, challenge: "abc" };
    assert.deepEqual(await (await push(challenge, { unsigned: true })).json(), { challenge: "abc" });
    assert.equal((await push({ ...challenge, token: "fake" }, { unsigned: true })).status, 403);
    const header = { app_id: "cli_app", token: verification, tenant_key: "tenant", event_type: "im.message.receive_v1" };
    const sender = { sender_type: "user", sender_id: { open_id: "ou_me" }, tenant_key: "tenant" };
    const message = {
      chat_type: "p2p", chat_id: "oc_private", message_type: "text",
      message_id: "om_1", content: JSON.stringify({ text: "hello world" }),
    };
    const packet = (h, s, m) => ({
      schema: "2.0", header: { ...header, ...h }, event: { sender: { ...sender, ...s }, message: { ...message, ...m } },
    });
    assert.equal((await push(packet(), { unsigned: true })).status, 403);
    assert.equal((await push(packet(), { bad: true })).status, 403);
    assert.equal((await push(packet(), { seconds: -3600 })).status, 403);
    assert.equal((await push(packet({ token: "wrong" }))).status, 403);
    for (const event of [
      packet({ tenant_key: "another" }), packet({ app_id: "cli_other" }),
      packet({}, { sender_id: { open_id: "ou_else" } }), packet({}, { sender_type: "app" }),
      packet({}, { tenant_key: "another" }), packet({}, {}, { chat_type: "group" }),
      packet({}, {}, { chat_id: "oc_else" }), packet({}, {}, { message_type: "image" }),
    ]) {
      event.event.message.message_id = "om_unwanted";
      assert.equal((await push(event)).status, 200);
    }
    assert.equal((await push(packet())).status, 200);
    const { value: received } = await first;
    assert.deepEqual(received, {
      id: "om_1", text: "hello world",
      address: { channelId: id, accountId: "cli_app", tenantId: "tenant", conversationId: "oc_private" },
      from: { channelId: id, accountId: "cli_app", tenantId: "tenant", externalUserId: "ou_me" },
    });
    await push(packet());
    await push(packet({}, {}, { message_id: "om_2" }));
    assert.deepEqual(accepted, ["om_1", "om_2"], "admission precedes pulling the next message");
    assert.equal((await input.next()).value.id, "om_2");
    const command = "/mesh allow aabbcc112233";
    const approval = { content: JSON.stringify({ text: command }) };
    await push(packet({}, { sender_id: { open_id: "ou_else" } }, { ...approval, message_id: "om_stranger" }));
    await push(packet({}, {}, { ...approval, chat_type: "group", message_id: "om_group" }));
    await push(packet({}, {}, { ...approval, message_id: "om_owner" }));
    assert.deepEqual(accepted, ["om_1", "om_2", "om_owner"]);
    assert.equal((await input.next()).value.text, command);
    const stopped = input.next();
    cancel.abort();
    assert.equal((await stopped).done, true);
    await assert.rejects(push(packet()));

    const calls = mockRequests(t, (url) => url.endsWith("/internal")
      ? { code: 0, tenant_access_token: "tenant-credential", expire: 3600 }
      : { code: 0, data: { message_id: "om_reply" } });
    for (const key of ["accountId", "tenantId", "channelId", "conversationId"]) {
      await assert.rejects(channel.send({ ...received.address, [key]: "else" }, { text: "no" }), /address/);
    }
    assert.equal(calls.length, 0);
    await channel.send(received.address, { text: "你好", replyTo: "om_1", suggestedReplies: suggestions });
    await channel.send(received.address, { text: "任务结果", replyTo: "om_unknown" });
    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, `https://${host}/open-apis/auth/v3/tenant_access_token/internal`);
    assert.deepEqual(calls[0].body, { app_id: "cli_app", app_secret: "fixture-secret" });
    assert.equal(calls[1].url, `https://${host}/open-apis/im/v1/messages/om_1/reply`);
    assert.equal(calls[1].headers.authorization, "Bearer tenant-credential");
    assert.match(JSON.parse(calls[1].body.content).text, /^你好.*继续看 j1/s);
    assert.equal(calls[2].url, `https://${host}/open-apis/im/v1/messages?receive_id_type=chat_id`);
    assert.equal(calls[2].body.receive_id, "oc_private");
    await channel.send(received.address, { text: "Mesh", suggestedReplies: [{ label: "允许本次", text: command }] });
    assert.equal(calls[3].body.receive_id, "oc_private");
    assert.equal(calls[3].body.msg_type, "text");
    assert.ok(JSON.parse(calls[3].body.content).text.endsWith(command));
  });
}

test("Telegram host keeps PA reports on the dispatch message and suppresses replay after restart", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { assistantKey, assistantPlugin, corePlugin } = await import("@pasa/core");
  const { localExecutorPlugin } = await import("@pasa/executor-local");
  const { streamRuntimePlugin } = await import("@pasa/runtime-fake-stream");
  const { sqliteStorePlugin } = await import("@pasa/store-sqlite");
  const { jobStoreKey } = await import("@pasa/types");
  const { runChannel } = await import("../packages/cli/dist/channel.js");
  const temp = await mkdtemp(join(tmpdir(), "pasa-im-"));
  process.env[tokenEnv] = "123:fixture";
  const kernel = new Kernel([telegramPlugin, assistantPlugin, corePlugin, localExecutorPlugin, streamRuntimePlugin, sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(temp, { recursive: true, force: true });
  });
  let stop;
  function update(update_id, message_id, text) {
    return { update_id, message: {
      message_id, text, from: { id: 456, is_bot: false }, chat: { type: "private", id: 456 },
    } };
  }
  const sent = [];
  mockRequests(t, (url, body) => {
    if (url.endsWith("/getMe")) return { ok: true, result: { id: 123, is_bot: true } };
    if (url.endsWith("/sendMessage")) {
      sent.push([body.chat_id, body.reply_parameters.message_id, body.text]);
      return { ok: true, result: {} };
    }
    if (body.offset > 0) stop.abort();
    return { ok: true, result: body.offset === 0 ? [
      update(1, 7, "/job work"), update(2, 7, "/job work"), update(3, 8, "hello"),
    ] : [] };
  });
  async function run(config) {
    stop = new AbortController();
    const { activePlugins } = await kernel.start(profile(
      { id: "channel-telegram", config }, "assistant", "executor-local", "core", "runtime-fake-stream",
      { id: "store-sqlite", config: { path: join(temp, "test.sqlite") } },
    ));
    await runChannel(kernel, activePlugins, "telegram", config, stop.signal);
    await kernel.get(assistantKey).idle();
    const jobs = kernel.get(jobStoreKey).list();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].output, "stream: WORK");
    assert.equal(jobs[0].report.outcome, "unknown");
    assert.ok(jobs[0].deliveredAt);
    await kernel.stop();
  }
  await run(telegram);
  await run(telegram);
  await assert.rejects(run({ ...telegram, ownerId: "789" }), /数据库/);
  assert.equal(sent.length, 3);
  assert.ok(sent.every(([owner]) => owner === 456));
  assert.equal(sent[0][1], 7);
  assert.match(sent[0][2], /接下.*\n任务 j1$/);
  assert.ok(sent.some(([, reply, text]) => reply === 8 && text.includes("HELLO")));
  const taskReplies = sent.filter(([, reply]) => reply === 7);
  assert.equal(taskReplies.length, 2);
  assert.match(taskReplies[1][2], /没能核对出结论.*\n任务 j1$/);
  assert.doesNotMatch(JSON.stringify(taskReplies), /stream: WORK|queued|succeeded/);
});

test("one owner sees Web and Telegram together, with private replies, distinct IDs and failed deliveries", {
  timeout: 7000,
}, async t => {
  const { assistantPlugin, corePlugin } = await import("@pasa/core");
  const { localExecutorPlugin } = await import("@pasa/executor-local");
  const { streamRuntimePlugin } = await import("@pasa/runtime-fake-stream");
  const { sqliteStorePlugin } = await import("@pasa/store-sqlite");
  const { webPlugin } = await import("@pasa/channel-web");
  const { runChannel } = await import("../packages/cli/dist/channel.js");
  const { setTimeout: wait } = await import("node:timers/promises");
  const request = globalThis.fetch;
  const stop = new AbortController();
  const nextUpdate = Promise.withResolvers();
  const fail = Promise.withResolvers();
  const sent = [];
  process.env[tokenEnv] = "123:fixture";
  mockRequests(t, async (url, body, options) => {
    if (url.endsWith("/getMe")) return { ok: true, result: { id: 123, is_bot: true } };
    if (url.endsWith("/sendMessage")) {
      if (body.reply_parameters.message_id === 103) {
        await Promise.race([fail.promise, once(stop.signal, "abort")]);
        throw new Error("SECRET service detail " + url);
      }
      sent.push([body.reply_parameters.message_id, body.text]);
      return { ok: true, result: {} };
    }
    const update = (update_id, message_id, text, owner = 456) => ({ update_id, message: {
      message_id, text, from: { id: owner, is_bot: false }, chat: { type: "private", id: owner },
    } });
    if (body.offset === 0) return { ok: true, result: [
      update(1, 101, "/job private-telegram"), update(2, 102, "SECRET foreign user", 789),
      update(3, 101, "/job duplicate"),
    ] };
    if (body.offset === 4) {
      await Promise.race([nextUpdate.promise, once(options.signal, "abort")]);
      return { ok: true, result: [update(4, 103, "hello-from-telegram")] };
    }
    await once(options.signal, "abort");
    return { ok: true, result: [] };
  });
  const kernel = new Kernel([telegramPlugin, webPlugin, assistantPlugin, corePlugin, localExecutorPlugin,
    streamRuntimePlugin, sqliteStorePlugin]);
  const { activePlugins } = await kernel.start(profile(
    { id: "channel-telegram", config: telegram }, { id: "channel-web", config: { port: 0 } },
    "assistant", "core", "executor-local", "runtime-fake-stream",
    { id: "store-sqlite", config: { path: ":memory:" } },
  ));
  const server = Promise.withResolvers();
  const host = runChannel(kernel, activePlugins, "telegram", telegram, stop.signal, undefined, server.resolve);
  t.after(async () => { stop.abort(); await host; await kernel.stop(); });
  const url = await server.promise;
  await request(url + "/api/messages", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "101", text: "/job debug-web" }),
  });
  async function until(ready) {
    for (let i = 0; i < 100; i++) {
      const current = await (await request(url + "/api/state")).json();
      if (ready(current)) return current;
      await wait(20);
    }
    assert.fail("Timed out waiting for IM and Web host");
  }
  const state = await until(s => s.jobs.length === 2 && s.jobs.every(j => j.deliveredAt));
  assert.equal(state.imStatus, "listening");
  assert.equal(state.shadowInbox.byRole.user, 2);
  assert.equal(state.jobs.length, 2);
  assert.equal(state.jobs.find(j => j.goal === "debug-web").channel, "web");
  assert.equal(state.jobs.find(j => j.goal === "private-telegram").channel, "telegram");
  assert.equal(sent.length, 2);
  const telegramJob = state.jobs.find(j => j.channel === "telegram");
  assert.ok(sent.every(([id, text]) => id === 101 && text.endsWith("\n任务 " + telegramJob.id)));
  assert.doesNotMatch(JSON.stringify(sent), /debug-web|private-telegram/i);
  assert.equal(state.messages.length, 6);
  assert.equal(new Set(state.messages.map(m => m.id)).size, 6);
  assert.equal(new Set(state.messages.map(m => m.traceId)).size, 2);
  for (const [channel, peer, pattern] of [
    ["web", "本机", /debug-web/i], ["telegram", "456", /private-telegram/i],
  ]) {
    const rows = state.messages.filter(m => m.channel === channel);
    const user = rows.find(m => m.role === "user");
    const job = state.jobs.find(j => j.channel === channel);
    assert.equal(rows.length, 3);
    assert.equal(user.status, "received");
    assert.match(user.text, pattern);
    assert.match(job.output, pattern);
    assert.equal(job.traceId, user.traceId);
    assert.ok(rows.every(m => m.traceId === user.traceId && m.peer === peer));
    const replies = rows.filter(m => m.role !== "user");
    assert.deepEqual(replies.map(m => m.kind), ["dispatch", "report"]);
    for (const m of replies) {
      assert.equal(m.role, "pa");
      assert.equal(m.replyTo, user.id);
      assert.equal(m.status, "sent");
      assert.deepEqual(m.jobIds, [job.id]);
      assert.doesNotMatch(m.text, /debug-web|private-telegram/i);
    }
    assert.ok(replies[0].durationMs >= 0);
    assert.equal(replies[1].text, job.report.text);
    assert.equal(job.report.outcome, "unknown");
    if (channel === "telegram") {
      assert.deepEqual(sent, replies.map(m => [101, m.text + "\n任务 " + job.id]));
    }
  }
  nextUpdate.resolve();
  const pending = await until(s => s.messages.some(m =>
    m.replyTo === "telegram:103" && m.status === "pending" && m.text.includes("HELLO-FROM-TELEGRAM")));
  const inFlight = pending.messages.find(m => m.replyTo === "telegram:103");
  assert.ok(pending.session.sessionId);
  await request(url + "/api/messages", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "103", text: "hello-from-web" }),
  });
  const chatting = await until(s => s.messages.some(m => m.replyTo === "103" && m.status === "sent"));
  assert.equal(chatting.session.sessionId, pending.session.sessionId);
  assert.equal(chatting.messages.find(m => m.id === inFlight.id).status, "pending");
  assert.match(chatting.messages.find(m => m.replyTo === "103").text, /HELLO-FROM-WEB/);
  assert.equal(sent.length, 2);
  fail.resolve();
  const failed = await until(s => s.messages.some(m => m.id === inFlight.id && m.status === "failed"));
  assert.equal(failed.messages.length, 10);
  assert.doesNotMatch(JSON.stringify(failed), /SECRET|123:fixture|duplicate/);
});

test("Telegram quiet PA decisions run the job silently, preserve the report and do not mute the next turn", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { assistantKey, assistantPlugin, corePlugin } = await import("@pasa/core");
  const { localExecutorPlugin } = await import("@pasa/executor-local");
  const { streamRuntimePlugin } = await import("@pasa/runtime-fake-stream");
  const { sqliteStorePlugin } = await import("@pasa/store-sqlite");
  const { jobStoreKey } = await import("@pasa/types");
  const { runChannel } = await import("../packages/cli/dist/channel.js");
  const { scriptedPA } = await import("./fixtures.mjs");
  const runtime = scriptedPA(streamRuntimePlugin, text => {
    if (text === "/job work") return { type: "completed", structuredReply: {
      version: 2, text: "[quiet] 我会去核实。", jobs: [{ id: 1, goal: "work" }],
    } };
    if (text === "你好") return { type: "completed", finalAnswer: "我在。" };
    return { type: "completed", structuredReply: { outcome: "done", text: "[quiet] 没有变化。" } };
  });
  const temp = await mkdtemp(join(tmpdir(), "pasa-im-quiet-"));
  process.env[tokenEnv] = "123:fixture";
  const kernel = new Kernel([telegramPlugin, assistantPlugin, corePlugin, localExecutorPlugin, runtime, sqliteStorePlugin]);
  t.after(async () => { await kernel.stop(); await rm(temp, { recursive: true, force: true }); });
  const stop = new AbortController();
  const sent = [];
  mockRequests(t, (url, body) => {
    if (url.endsWith("/getMe")) return { ok: true, result: { id: 123, is_bot: true } };
    if (url.endsWith("/sendMessage")) {
      sent.push([body.reply_parameters.message_id, body.text]);
      return { ok: true, result: {} };
    }
    if (body.offset > 0) stop.abort();
    return { ok: true, result: body.offset === 0 ? ["/job work", "你好"].map((text, n) => ({
      update_id: n + 1, message: { message_id: n + 7, text, from: {id:456, is_bot:false}, chat:{type:"private",id:456} },
    })) : [] };
  });
  const { activePlugins } = await kernel.start(profile(
    { id: "channel-telegram", config: telegram }, "assistant", "executor-local", "core", "runtime-fake-stream",
    { id: "store-sqlite", config: { path: join(temp, "state.sqlite") } },
  ));
  await runChannel(kernel, activePlugins, "telegram", telegram, stop.signal);
  await kernel.get(assistantKey).idle();
  assert.deepEqual(sent, [[8, "我在。"]]);
  const job = kernel.get(jobStoreKey).get("j1");
  assert.equal(job.output, "stream: WORK");
  assert.deepEqual(job.report, { outcome: "done", text: "没有变化。", quiet: true });
  assert.ok(job.deliveredAt);
});
