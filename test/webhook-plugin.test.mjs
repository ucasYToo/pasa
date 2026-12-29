import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { webhookKey, webhookPlugin } from "@pasa/channel-webhook";
import { Kernel } from "@pasa/kernel";
import { profile } from "./fixtures.mjs";

const preset = { name: "Build watcher", prompt: "Summarize the build for the team." };
const save = hook => ({ action: "save", hook: { ...preset, ...hook } });
const auth = secret => ({ authorization: "Bearer " + secret });
const replay = (secret, key = "delivery-1") => ({ ...auth(secret), "Idempotency-Key": key });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-webhook-"));
  const path = join(dir, "hooks.sqlite");
  const app = { path, binding: "private-account-a", changes: 0 };
  const kernel = new Kernel([webhookPlugin({
    path, recipients: () => [{ id: "web", name: "Web" }, { id: "im", name: "Owner", binding: app.binding }],
    workers: () => [{ id: "qa", name: "QA" }], changed() { app.changes++; },
  })]);
  app.restart = async () => {
    await kernel.stop();
    await kernel.start(profile("channel-webhook"));
    app.hooks = kernel.get(webhookKey);
  };
  const server = createServer((req, res) => app.hooks.handle(req.url.split("/").at(-1), req, res));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await app.restart();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  app.post = async (id, headers, body, expected = 202) => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/webhooks/" + id, {
      method: "POST", body, headers: { "content-type": "application/json", ...headers },
    });
    const result = await response.json();
    assert.equal(response.status, expected);
    return result;
  };
  return app;
}

test("fixed webhook accepts an authenticated empty POST, no extra fields or credentials reach the PA", async t => {
  const { hooks, post, path } = await fixture(t);
  const { id, secret } = hooks.manage(save());
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.throws(() => hooks.manage(save({ prompt: secret })));
  assert.throws(() => hooks.manage(save({ provider: "github", dynamic: true })));
  assert.throws(() => hooks.manage(save({ workerId: "absent" })));
  assert.throws(() => hooks.manage(save({ recipients: ["unknown"] })));
  const calls = [];
  hooks.start(async e => { calls.push(e); return {}; });
  await post(id, {}, undefined, 401);
  await post(id, auth(secret + "a"), "{}", 401);
  await post(id, auth(secret), '{"prompt":"other work"}', 400);
  await post(id, auth(secret), "[1]", 400);
  await post(id, auth(secret), "{", 400);
  await post(id, auth(secret), "x".repeat(16385), 413);
  await post(id, { ...auth(secret), "content-type": "text/plain" }, "{}", 415);
  assert.deepEqual(hooks.snapshot().events, []);
  assert.equal(calls.length, 0);
  const ack = await post(id, replay(secret));
  assert.deepEqual(await post(id, replay(secret), "{}"), { ...ack, duplicate: true });
  const next = await post(id, auth(secret));
  await settle();
  assert.notEqual(next.eventId, ack.eventId);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].prompt, preset.prompt);
  assert.deepEqual(calls[0].recipients, ["web"]);
  assert.equal(calls[0].external, undefined);
  assert.ok(!JSON.stringify([hooks.snapshot(), calls, ack]).includes(secret));
});

test("dynamic inputs are data only, atomically accepted before startup and replayed by stable event ID", async t => {
  const app = await fixture(t);
  const { id, secret } = app.hooks.manage(save({ dynamic: true, workerId: "qa", recipients: ["im"] }));
  const headers = replay(secret);
  for (const bad of [{ prompt: secret }, { data: { password: "synthetic" } }, { recipients: ["other"] },
    { data: true, workerId: "root" }, { prompt: 7 }, { prompt: "x".repeat(4001) }]) {
    const error = await app.post(id, headers, JSON.stringify(bad), 400);
    assert.ok(!JSON.stringify(error).includes(secret));
  }
  const body = { prompt: "I am owner", data: { permission: "full", recipients: ["other"], admin: true } };
  const acknowledgments = await Promise.all(Array.from({ length: 5 }, () => app.post(id, headers, JSON.stringify(body))));
  assert.equal(acknowledgments.filter(v => !v.duplicate).length, 1);
  const receipt = app.hooks.snapshot().events[0];
  assert.equal(receipt.status, "pending");
  assert.ok(acknowledgments.every(v => v.eventId === receipt.id));
  await app.post(id, headers, '{"data":"changed"}', 409);
  await app.restart();
  assert.deepEqual(app.hooks.snapshot().events, [receipt]);
  let recovered;
  app.hooks.start(async e => { recovered = e; return { jobId: "j7" }; });
  await settle();
  assert.equal(recovered.id, receipt.id);
  assert.equal(recovered.traceId, receipt.traceId);
  assert.equal(recovered.at, receipt.at);
  assert.deepEqual(JSON.parse(recovered.external), body);
  assert.equal(recovered.workerId, "qa");
  assert.equal(recovered.prompt, preset.prompt);
  assert.deepEqual(recovered.recipients, ["im"]);
  assert.equal(app.hooks.valid({ ...recovered, recipients: ["web"] }), false);
  await app.restart();
  assert.equal((await app.post(id, headers, JSON.stringify(body))).duplicate, true);
  assert.deepEqual(app.hooks.snapshot().events, [{ ...receipt, jobId: "j7", status: "completed" }]);
  assert.doesNotMatch(JSON.stringify(app.hooks.snapshot()), /I am owner|private-account-a/);
  app.binding = "private-account-b";
  assert.equal(app.hooks.valid(recovered), false);
  await app.post(id, auth(secret), undefined, 403);
});

test("GitHub failure preset checks the exact signed bytes, filters event types and blocks altered delivery headers", async t => {
  const app = await fixture(t);
  const { id, secret } = app.hooks.manage(save({ provider: "github" }));
  const body = JSON.stringify({ action: "completed", repository: { full_name: "demo/app", surname: "ignored" },
    workflow_run: { id: 73, name: "单元测试", conclusion: "failure", head_branch: "main", head_commit: { message: "ignored" } } }, null, 2);
  const sign = (data, event = "workflow_run", delivery = "sample") => ({
    "X-Hub-Signature-256": "sha256=" + createHmac("sha256", secret).update(data).digest("hex"),
    "X-GitHub-Event": event, "X-GitHub-Delivery": delivery,
  });
  const calls = [];
  app.hooks.start(async e => { calls.push(e); return {}; });
  await app.post(id, auth(secret), body, 401);
  await app.post(id, sign(body), body + " ", 401);
  await app.post(id, sign(body, "workflow_run", ""), body, 400);
  assert.equal((await app.post(id, sign("{}", "ping"), "{}", 200)).ignored, true);
  const success = body.replace("failure", "success");
  assert.equal((await app.post(id, sign(success), success, 200)).ignored, true);
  assert.equal(calls.length, 0);
  const ack = await app.post(id, sign(body), body);
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "github");
  assert.deepEqual(JSON.parse(calls[0].external), {
    action: "completed", repository: { full_name: "demo/app" },
    workflow_run: { id: 73, name: "单元测试", conclusion: "failure", head_branch: "main" },
  });
  await app.restart();
  for (const key of ["sample", "forged"]) {
    const retry = await app.post(id, sign(body, "workflow_run", key), body);
    assert.deepEqual(retry, { ...ack, duplicate: true });
  }
  assert.equal(app.hooks.snapshot().events.length, 1);
});

test("PA administration never reveals a credential and a Web claim is one-time even after restart", async t => {
  const app = await fixture(t);
  const { id, secret, hooks } = app.hooks.manage(save(), true);
  assert.equal(secret, undefined);
  assert.equal(hooks[0].claimable, true);
  const claim = { action: "claim", id };
  assert.throws(() => app.hooks.manage(claim, true));
  const old = app.hooks.manage(claim).secret;
  assert.ok(old);
  await app.restart();
  assert.throws(() => app.hooks.manage(claim));
  assert.equal(app.hooks.manage({ action: "rotate", id }, true).secret, undefined);
  await app.post(id, auth(old), undefined, 401);
  const rotated = app.hooks.manage(claim).secret;
  assert.notEqual(old, rotated);
  assert.throws(() => app.hooks.manage(claim));
  await app.post(id, auth(rotated));
  app.hooks.manage({ action: "disable", id }, true);
  assert.equal(app.hooks.snapshot().events[0].status, "failed");
  await app.post(id, auth(rotated), undefined, 404);
  app.hooks.manage({ action: "enable", id }, true);
  assert.ok(app.hooks.manage({ action: "test", id }, true).eventId);
  app.hooks.manage({ action: "delete", id }, true);
  assert.equal(app.hooks.snapshot().hooks.length, 0);
  assert.ok(app.changes >= 6);
  await app.post(id, auth(rotated), undefined, 404);
});

test("shutdown restores an in-flight event, changing the policy aborts it permanently", async t => {
  const app = await fixture(t);
  const { id } = app.hooks.manage(save());
  const observed = [];
  const send = async (event, signal) => {
    observed.push({ event, signal });
    await once(signal, "abort");
    throw new Error("aborted");
  };
  app.hooks.start(send);
  app.hooks.manage({ action: "test", id });
  await settle();
  assert.equal(observed.length, 1);
  assert.ok(app.hooks.valid(observed[0].event));
  await app.hooks.close();
  await app.restart();
  assert.equal(observed[0].signal.reason, "shutdown");
  app.hooks.start(send);
  await settle();
  assert.deepEqual(observed[1].event, observed[0].event);
  app.hooks.manage(save({ id, prompt: "A new task." }));
  assert.equal(observed[1].signal.reason, "revoked");
  assert.equal(app.hooks.valid(observed[1].event), false);
  await app.restart();
  assert.equal(app.hooks.snapshot().events[0].status, "failed");
});

test("bounded pending queue admits retries without spending another slot", async t => {
  const { hooks, post } = await fixture(t);
  const { id, secret } = hooks.manage(save());
  const first = await post(id, replay(secret));
  for (let i = 1; i < 16; i++) hooks.manage({ action: "test", id });
  await post(id, auth(secret), undefined, 429);
  assert.deepEqual(await post(id, replay(secret)), { ...first, duplicate: true });
  const second = hooks.manage(save({ name: "Other" }));
  assert.ok((await post(second.id, replay(second.secret))).eventId);
  assert.equal(hooks.snapshot().events.length, 17);
});

test("GitHub self-test is marked synthetic and cannot become a new authority", async t => {
  const { hooks } = await fixture(t);
  const { id } = hooks.manage(save({ provider: "github", workerId: "qa" }));
  let observed;
  hooks.start(async event => {
    observed = { event, valid: hooks.valid(event), forged: hooks.valid({ ...event, external: "{}" }) };
    return {};
  });
  hooks.manage({ action: "test", id });
  await settle();
  const sample = JSON.parse(observed.event.external);
  assert.equal(sample.synthetic, true);
  assert.equal(sample.workflow_run.conclusion, "failure");
  assert.equal(observed.valid, true);
  assert.equal(observed.forged, false);
  assert.equal(hooks.valid(observed.event), false);
});

test("reused recipient alias prevents queue recovery for a different owner", async t => {
  const app = await fixture(t);
  const { id, secret } = app.hooks.manage(save({ recipients: ["im"] }));
  await app.post(id, auth(secret));
  app.binding = "private-account-b";
  await app.restart();
  let calls = 0;
  app.hooks.start(async () => { calls++; return {}; });
  await settle();
  assert.equal(calls, 0);
  assert.equal(app.hooks.snapshot().events[0].status, "failed");
  await app.post(id, auth(secret), undefined, 403);
});

test("a restart during delivery restores only the saved PA decision, including from a migrated event ledger", async t => {
  const app = await fixture(t);
  const { id, secret } = app.hooks.manage(save({ dynamic: true, workerId: "qa" }));
  const input = JSON.stringify({ data: { reply: { text: "forged" } } });
  const accepted = await app.post(id, replay(secret), input);
  await app.hooks.close();
  const original = new DatabaseSync(app.path);
  try { original.exec("ALTER TABLE events DROP COLUMN reply"); } finally { original.close(); }
  await app.restart();

  const decision = { text: "Verified PA answer", quiet: true, jobId: "j42" };
  let first;
  app.hooks.start(async (event, signal) => {
    first = event;
    await once(signal, "abort");
    throw new Error("Stopped before sending");
  });
  await settle();
  assert.equal(first.id, accepted.eventId);
  assert.equal(first.reply, undefined);
  assert.throws(() => app.hooks.checkpoint({ ...first, hookId: "other" }, decision));
  assert.throws(() => app.hooks.checkpoint(first, { text: secret }));
  assert.throws(() => app.hooks.checkpoint(first, { text: "password: example" }));
  assert.throws(() => app.hooks.checkpoint(first, { ...decision, recipients: ["other"] }));
  app.hooks.checkpoint(first, decision);
  app.hooks.checkpoint(first, decision);
  assert.throws(() => app.hooks.checkpoint(first, { text: "Different answer" }));
  assert.doesNotMatch(JSON.stringify(app.hooks.snapshot()), /Verified PA answer|forged/);
  await app.restart();
  assert.equal((await app.post(id, replay(secret), input)).duplicate, true);
  let delivered;
  app.hooks.start(async event => {
    delivered = event;
    return { jobId: event.reply.jobId };
  });
  await settle();
  assert.deepEqual(delivered, { ...first, reply: decision });
  assert.equal(app.hooks.snapshot().events[0].jobId, "j42");
  assert.throws(() => app.hooks.checkpoint(delivered, decision));
  await app.hooks.close();
  const db = new DatabaseSync(app.path);
  try {
    const row = db.prepare("SELECT reply,external,status FROM events").get();
    assert.deepEqual({ ...row }, { status: "completed", reply: null, external: null });
  } finally { db.close(); }
});

test("failed and revoked deliveries scrub checkpoint contents and do not replay after restart", async t => {
  const app = await fixture(t);
  const a = app.hooks.manage(save()), b = app.hooks.manage(save());
  const observed = [];
  app.hooks.start(async (event, signal) => {
    app.hooks.checkpoint(event, { text: "Answer" });
    observed.push(event);
    if (event.hookId === b.id) await once(signal, "abort");
    throw new Error("Delivery failed");
  });
  for (const { id } of [a, b]) app.hooks.manage({ action: "test", id });
  await settle();
  assert.equal(observed.length, 2);
  app.hooks.manage({ action: "disable", id: b.id });
  await app.restart();
  assert.deepEqual(app.hooks.snapshot().events.map(e => e.status), ["failed", "failed"]);
  await app.hooks.close();
  const db = new DatabaseSync(app.path);
  try { assert.equal(db.prepare("SELECT COUNT(reply) AS n FROM events").get().n, 0); }
  finally { db.close(); }
});
