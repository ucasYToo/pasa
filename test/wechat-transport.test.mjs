import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWechatPlugin, defaultIm, imFromPlugin, imPluginConfig, missingEnv, parseIm } from "@pasa/channels-im";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { channelAdapterKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

const config = { accountId: "pasa-1@im.bot", ownerId: "owner@im.wechat" };
const credentials = { token: "TEST_BOT_TOKEN", baseUrl: "https://ilinkai.weixin.qq.com/" };
const text = value => ({ type: 1, text_item: { text: value } });
const incoming = (id, extra = {}) => ({
  message_id: id, message_type: 1, message_state: 2, from_user_id: config.ownerId,
  to_user_id: config.accountId, context_token: "PRIVATE_" + id, item_list: [text("第 " + id + " 条")], ...extra,
});

async function start(t, { path = ":memory:", ids = config, load = () => credentials } = {}) {
  const kernel = new Kernel([createWechatPlugin(load), sqliteStorePlugin]);
  await kernel.start(profile({ id: "channel-wechat", config: ids }, { id: "store-sqlite", config: { path } }));
  t.after(() => kernel.stop());
  const channel = kernel.get(channelAdapterKey("wechat"));
  const address = { ...channel.instance, conversationId: ids.ownerId };
  return { kernel, channel, address };
}

function mock(t, answer) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const call = { url, headers: new Headers(init.headers), body: JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    const data = await answer(call, calls.length);
    return data instanceof Response ? data : Response.json(data);
  });
  return calls;
}

test("WeChat settings only reference the scanned bot and owner", () => {
  const im = { ...defaultIm, channel: "wechat", ...config };
  const entry = { id: "channel-wechat", config };
  assert.deepEqual(parseIm({ ...im, tokenEnv: "OLD", port: 8787, tenantId: "old" }), im);
  assert.deepEqual(imPluginConfig(im), entry);
  assert.deepEqual(imFromPlugin(entry.id, config), im);
  assert.deepEqual(missingEnv(im), []);
  for (const extra of [{ ownerId: "*" }, { accountId: "" }, { token: "PRIVATE" }, { baseUrl: "https://other.invalid" }]) {
    assert.throws(() => imFromPlugin(entry.id, { ...config, ...extra }), TypeError);
  }
});

test("WeChat forwards complete owner text only, preserving int64 IDs and the original reply context", async t => {
  const loaded = [];
  const { channel, address } = await start(t, { load: (...args) => { loaded.push(args); return credentials; } });
  const messages = [
    incoming(1, { from_user_id: "stranger" }), incoming(2, { group_id: "group" }),
    incoming(3, { to_user_id: "another" }), incoming(4, { message_type: 2 }),
    incoming(5, { message_state: 1 }), incoming(6, { item_list: [{ type: 5, video_item: {} }] }),
    incoming(7, { delete_time_ms: 123 }), incoming(8, { item_list: [text(" ")] }),
    incoming("large", { item_list: [text("正文"), { type: 4 }, text("第二段")] }),
    incoming("large"), incoming(9),
  ];
  const calls = mock(t, ({ url }) => {
    if (url.endsWith("/sendmessage")) return { ret: 0 };
    return new Response(JSON.stringify({ ret: 0, msgs: messages, get_updates_buf: "cursor" })
      .replaceAll('"message_id":"large"', '"message_id":9223372036854775799'));
  });
  const cancel = new AbortController();
  const accepted = [];
  let ready = 0;
  const stream = channel.receive(cancel.signal, () => ready++, m => accepted.push(m.id));
  const { value: first } = await stream.next();
  assert.deepEqual(loaded, [[config.accountId, config.ownerId]]);
  assert.equal(ready, 1);
  assert.deepEqual(accepted, ["9223372036854775799", "9"]);
  assert.deepEqual(first, {
    id: accepted[0], text: "正文\n第二段", address,
    from: { ...channel.instance, externalUserId: config.ownerId },
  });
  assert.equal((await stream.next()).value.id, "9");
  const poll = calls[0];
  assert.equal(poll.url, credentials.baseUrl + "ilink/bot/getupdates");
  assert.equal(poll.body.get_updates_buf, "");
  assert.match(poll.body.base_info.channel_version, /^3\.\d+\.\d+/);
  assert.equal(poll.headers.get("authorization"), "Bearer " + credentials.token);
  assert.equal(poll.headers.get("authorizationtype"), "ilink_bot_token");
  assert.equal(poll.headers.get("ilink-app-id"), "bot");
  assert.match(Buffer.from(poll.headers.get("x-wechat-uin"), "base64").toString(), /^\d+$/);
  assert.equal(channel.capabilities.replyTo, true);
  assert.equal(channel.capabilities.suggestedReplies, "text");
  await assert.rejects(channel.send({ ...address, conversationId: "another" }, { text: "不会送出" }), /address/);
  await channel.send(address, { replyTo: first.id, text: "a".repeat(3499) + "😃",
    suggestedReplies: [{ label: "再核对", text: "核实任务 j1" }] });
  assert.equal(calls.length, 3);
  const [part1, part2] = calls.slice(1).map(c => c.body.msg);
  assert.notEqual(part1.client_id, part2.client_id);
  assert.equal(part1.item_list[0].text_item.text, "a".repeat(3499));
  assert.match(part2.item_list[0].text_item.text, /^😃.*再核对.*核实任务 j1/s);
  for (const { body, url } of calls.slice(1)) {
    assert.equal(url, credentials.baseUrl + "ilink/bot/sendmessage");
    assert.equal(body.msg.context_token, "PRIVATE_large");
    assert.equal(body.msg.to_user_id, config.ownerId);
    assert.equal(body.msg.message_type, 2);
    assert.equal(body.msg.message_state, 2);
  }
  cancel.abort();
  assert.equal((await stream.next()).done, true);
});

test("WeChat offers a copyable Mesh command only in the owner's private chat", async t => {
  const { channel, address } = await start(t);
  assert.equal(channel.capabilities.privateOwner, true);
  const command = "/mesh allow aabbcc112233";
  const item_list = [text(command)];
  const calls = mock(t, ({ url }, n) => url.endsWith("/sendmessage") ? { ret: 0 } : n > 1 ? { ret: -14 } : { msgs: [
    incoming(1, { item_list, from_user_id: "stranger" }),
    incoming(2, { item_list, group_id: "group" }),
    incoming(3, { item_list, to_user_id: "another" }),
    incoming(4, { item_list }),
  ] });
  const accepted = [];
  const input = channel.receive(AbortSignal.timeout(3000), undefined, message => accepted.push(message.id));
  assert.equal((await input.next()).value.text, command);
  assert.deepEqual(accepted, ["4"]);
  await input.return();
  await channel.send(address, { text: "Mesh", suggestedReplies: [{ label: "允许本次", text: command }] });
  const sent = calls[1].body.msg;
  assert.equal(sent.to_user_id, config.ownerId);
  assert.equal(sent.context_token, "PRIVATE_4");
  assert.equal(sent.item_list[0].type, 1);
  assert.ok(sent.item_list[0].text_item.text.endsWith(command));
});

test("WeChat persists cursors and reply contexts by bot and owner, skips duplicates and cancels polls", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-wechat-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "test.sqlite");
  const waiting = Promise.withResolvers();
  const polls = [];
  const sent = [];
  mock(t, ({ url, body, signal }) => {
    if (url.endsWith("/sendmessage")) { sent.push(body.msg); return { ret: 0 }; }
    polls.push(body.get_updates_buf);
    if (polls.length === 1) return { ret: 0, msgs: [incoming(1), incoming(2)], get_updates_buf: "saved" };
    if (polls.length === 2) {
      waiting.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
    if (polls.length === 3) return { ret: 0, msgs: [incoming(1, { context_token: "stale" }), incoming(3)] };
    return { ret: 0, msgs: [incoming(1, { to_user_id: "pasa-2@im.bot", context_token: "PRIVATE_BOT2" })] };
  });
  const a = await start(t, { path });
  const cursor = new AbortController();
  const stream = a.channel.receive(cursor.signal);
  assert.equal((await stream.next()).value.id, "1");
  assert.equal((await stream.next()).value.id, "2");
  const done = stream.next();
  const pending = await waiting.promise;
  await a.kernel.stop();
  assert.ok(pending.aborted);
  assert.equal((await done).done, true);
  const b = await start(t, { path });
  await b.channel.send(b.address, { text: "定时消息" });
  assert.equal((await b.channel.receive(cursor.signal).next()).value.id, "3");
  await b.channel.send(b.address, { text: "任务完成", replyTo: "1" });
  await b.kernel.stop();
  const c = await start(t, { path, ids: { ...config, ownerId: "other@im.wechat" } });
  await c.channel.send(c.address, { text: "刚启动" });
  await c.kernel.stop();
  const d = await start(t, { path, ids: { ...config, accountId: "pasa-2@im.bot" } });
  await d.channel.send(d.address, { text: "刚启动" });
  assert.equal((await d.channel.receive(cursor.signal).next()).value.id, "1");
  await d.channel.send(d.address, { text: "任务1完成", replyTo: "1" });
  assert.deepEqual(polls, ["", "saved", "saved", ""]);
  assert.deepEqual(sent.map(msg => msg.context_token), ["PRIVATE_2", "PRIVATE_1", undefined, undefined, "PRIVATE_BOT2"]);
});

test("WeChat recovers from poll timeout and does not treat authorization errors as empty updates", async t => {
  const { channel, address } = await start(t);
  const calls = mock(t, (_, n) => [
    new Response(null, { status: 408 }), { msgs: [incoming(42)] },
    { errcode: -14, errmsg: "PRIVATE" }, { ret: 3, errmsg: "PRIVATE" }, new Response(null, { status: 401 }),
  ][n - 1]);
  const input = channel.receive(new AbortController().signal);
  assert.equal((await input.next()).value.id, "42");
  await assert.rejects(input.next(), /重新扫码/);
  await assert.rejects(channel.send(address, { text: "回报" }), e => !e.cause && !e.message.includes("PRIVATE"));
  await assert.rejects(channel.receive(new AbortController().signal).next(), /重新扫码/);
  assert.equal(calls.length, 5);
});

test("WeChat does not expose credentials from the credential store or requests to an unexpected host", async t => {
  const calls = mock(t, () => ({}));
  for (const load of [() => { throw new Error("PRIVATE"); }, () => ({ ...credentials, baseUrl: "https://not-wechat.invalid/" })]) {
    const { channel, address } = await start(t, { load });
    await assert.rejects(channel.send(address, { text: "hello" }), e => !e.cause && !e.message.includes("PRIVATE"));
  }
  assert.equal(calls.length, 0);
});
