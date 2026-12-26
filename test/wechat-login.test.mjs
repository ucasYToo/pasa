import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WechatLogin } from "@pasa/channels-im";

const origin = "https://ilinkai.weixin.qq.com";
const accountId = "bot@im.bot", ownerId = "user@im.wechat";
const code = { qrcode: "PRIVATE_CODE=+&", qrcode_img_content: "https://qr.weixin.qq.com/example" };
const confirmed = {
  status: "confirmed", ilink_bot_id: accountId, ilink_user_id: ownerId,
  bot_token: "PRIVATE_TOKEN", baseurl: "https://region.weixin.qq.com/",
};

function setup(t, replies, file = "") {
  const requests = [];
  const stop = new AbortController();
  const login = new WechatLogin(file);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url: new URL(url), ...options, headers: new Headers(options.headers) });
    const answer = replies.shift();
    if (!answer) throw new Error("Unexpected request");
    return typeof answer === "function" ? answer(options.signal) : Response.json(answer);
  });
  return {
    requests, login, stop,
    start: () => login.request({ action: "start" }, stop.signal),
    poll: (id, pin) => login.request({ action: "poll", id, pin }, stop.signal),
    cancel: id => login.request({ action: "cancel", id }, stop.signal),
  };
}

async function storage(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-wechat-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "fictional.settings.json");
}

test("WeChat self-bind uses separate QR display and poll data, a trusted redirect and a one-time PIN", async t => {
  const file = await storage(t);
  const { start, poll, requests } = setup(t, [
    code, { status: "wait" }, { status: "scaned_but_redirect", redirect_host: "region.weixin.qq.com" },
    { status: "confirmed_but_need_verifycode" }, { status: "need_verifycode" }, { status: "scaned" }, confirmed,
  ], file);
  const qr = await start();
  const { id } = qr;
  assert.deepEqual(qr, { status: "qr", id, qr: code.qrcode_img_content });
  assert.notEqual(id, code.qrcode);
  const post = requests[0];
  assert.equal(post.method, "POST");
  assert.equal(post.url.href, origin + "/ilink/bot/get_bot_qrcode?bot_type=3");
  assert.deepEqual(JSON.parse(post.body), { local_token_list: [] });
  assert.equal(post.headers.get("AuthorizationType"), "ilink_bot_token");
  assert.match(Buffer.from(post.headers.get("X-WECHAT-UIN"), "base64").toString(), /^\d+$/);
  assert.equal((await poll(id)).status, "waiting");
  assert.equal((await poll(id)).status, "scanned");
  assert.equal((await poll(id)).status, "pin");
  await assert.rejects(poll(id, "not digits"), /数字/);
  assert.equal((await poll(id)).status, "pin");
  assert.equal(requests.length, 4);
  assert.equal((await poll(id, "1234")).status, "pin");
  assert.equal((await poll(id, "0031")).status, "scanned");
  assert.deepEqual(await poll(id), { status: "confirmed", id, accountId, ownerId });
  assert.equal((await poll(id)).status, "expired");
  assert.equal(requests.length, 7);
  for (const [i, item] of requests.entries()) {
    assert.equal(item.redirect, "error");
    assert.equal(item.headers.get("iLink-App-Id"), "bot");
    assert.equal(item.headers.get("iLink-App-ClientVersion"), String(0x030001));
    assert.equal(item.headers.has("authorization"), false);
    if (!i) continue;
    assert.equal(item.method, "GET");
    assert.equal(item.body, undefined);
    assert.equal(item.url.origin, i <= 2 ? origin : "https://region.weixin.qq.com");
    assert.equal(item.url.pathname, "/ilink/bot/get_qrcode_status");
    assert.equal(item.url.searchParams.get("qrcode"), code.qrcode);
    assert.equal(item.url.searchParams.get("verify_code"), i === 4 ? "1234" : i === 5 ? "0031" : null);
    assert.equal(item.headers.has("AuthorizationType"), false);
    assert.equal(item.headers.has("X-WECHAT-UIN"), false);
  }
  const dir = file + ".wechat";
  const entries = await readdir(dir);
  assert.equal(entries.length, 1);
  const path = join(dir, entries[0]);
  const data = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(data, { accountId, ownerId, token: confirmed.bot_token, baseUrl: "https://region.weixin.qq.com" });
  const restarted = new WechatLogin(file);
  assert.deepEqual(restarted.load(accountId, ownerId), { token: confirmed.bot_token, baseUrl: data.baseUrl });
  assert.throws(() => restarted.load(accountId, "other"), TypeError);
  assert.throws(() => restarted.load("other", ownerId), TypeError);
  if (process.platform !== "win32") {
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    await chmod(path, 0o644);
    assert.throws(() => restarted.load(accountId, ownerId), TypeError);
    await chmod(path, 0o600);
  }
  await writeFile(path, JSON.stringify({ ...data, ownerId: "different" }));
  assert.throws(() => restarted.load(accountId, ownerId), /扫码/);
});

test("WeChat refreshes an expired or blocked code only twice and never forwards the old PIN", async t => {
  const second = { qrcode: "second", qrcode_img_content: "new" };
  const third = { qrcode: "third", qrcode_img_content: "again" };
  const { start, poll, requests } = setup(t, [
    code, { status: "need_verifycode" }, { status: "verify_code_blocked" }, second,
    { status: "expired" }, third, { status: "expired" },
  ]);
  const { id } = await start();
  assert.equal((await poll(id)).status, "pin");
  assert.deepEqual(await poll(id, "5330"), { status: "qr", id, qr: "new" });
  assert.deepEqual(await poll(id), { status: "qr", id, qr: "again" });
  assert.equal((await poll(id)).status, "expired");
  assert.equal(requests.length, 7);
  for (const item of requests.slice(3)) assert.doesNotMatch(item.url.href + item.body, /verify_code|PRIVATE|5330/);
  assert.equal(requests[4].url.searchParams.get("qrcode"), "second");
  assert.equal(requests[6].url.searchParams.get("qrcode"), "third");
});

test("WeChat keeps a pending PIN only inside its binding, then omits it after scan acknowledgement", async t => {
  const { start, poll, requests, login } = setup(t, [
    code, { status: "need_verifycode" }, { status: "wait" }, { status: "scaned" }, confirmed,
  ]);
  const { id } = await start();
  await assert.rejects(poll(id, "001122"), /验证码/);
  assert.equal((await poll(id)).status, "pin");
  assert.equal((await poll(id, "001122")).status, "waiting");
  assert.doesNotMatch(JSON.stringify(login), /001122|PRIVATE/);
  assert.equal((await poll(id)).status, "scanned");
  assert.equal((await poll(id)).status, "confirmed");
  assert.deepEqual(requests.map(r => r.url.searchParams.get("verify_code")), [null, null, "001122", "001122", null]);
  assert.doesNotMatch(JSON.stringify(login), /001122|PRIVATE/);
});

test("WeChat cancellation, a replacement QR or a disconnected browser cannot save a late confirmation", async t => {
  for (const reason of ["cancel", "restart", "disconnect"]) {
    const next = Promise.withResolvers();
    const { start, poll, cancel, stop, requests, login } = setup(t, [code, () => next.promise, code]);
    const { id } = await start();
    const late = poll(id);
    await assert.rejects(poll(id), /稍候/);
    if (reason === "cancel") assert.equal((await cancel(id)).status, "cancelled");
    if (reason === "restart") assert.notEqual((await start()).id, id);
    if (reason === "disconnect") stop.abort();
    assert.equal(requests[1].signal.aborted, true);
    next.resolve(Response.json(confirmed));
    assert.equal((await late).status, "cancelled");
    assert.throws(() => login.load(accountId, ownerId), TypeError);
    t.mock.restoreAll();
  }
});

test("WeChat ignores a transient poll error and keeps temporary credentials scoped to one instance", async t => {
  const { start, poll, login } = setup(t, [code, () => { throw new Error("PRIVATE_CODE"); }, confirmed]);
  const { id } = await start();
  assert.equal((await poll(id)).status, "waiting");
  assert.equal((await poll(id)).status, "confirmed");
  assert.equal(login.load(accountId, ownerId).token, confirmed.bot_token);
  assert.throws(() => new WechatLogin("").load(accountId, ownerId), TypeError);
});

test("WeChat login rejects untrusted origins, protocol failures and malformed credentials without disclosing secrets", async t => {
  const replies = [
    { status: "scaned_but_redirect", redirect_host: "a.weixin.qq.com.example.org" },
    { status: "scaned_but_redirect", redirect_host: "127.0.0.1:8080" },
    { ...confirmed, baseurl: "http://region.weixin.qq.com" },
    { ...confirmed, baseurl: "https://a.example.org@region.weixin.qq.com" },
    { ...confirmed, baseurl: "https://region.weixin.qq.com:1234/foo" },
    { ...confirmed, bot_token: "bad\ntoken" }, { ...confirmed, ilink_user_id: "" },
    { ...confirmed, errcode: -1, errmsg: "PRIVATE_ERROR" }, { ...confirmed, status: "binded_redirect" },
    () => new Response("PRIVATE_DATA", { status: 401 }), () => new Response("PRIVATE_MALFORMED"),
  ];
  const { start, poll, login } = setup(t, [code, ...replies]);
  const { id } = await start();
  for (const _ of replies) {
    await assert.rejects(poll(id), e => e instanceof TypeError && !/PRIVATE/.test(e.message));
    assert.throws(() => login.load(accountId, ownerId), TypeError);
  }
});
