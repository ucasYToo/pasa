import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { Kernel } from "@pasa/kernel";
import { packExecutorKey, packKey, packPlugin } from "@pasa/pack";
import { definePlugin, jobExecutorKey, jobStoreKey } from "@pasa/types";
import { digest, Inbox, readLimits } from "../packages/pack/dist/inbox.js";
import { Outbox } from "../packages/pack/dist/outbox.js";
import { Ledger, secret, token, unlimited } from "../packages/pack/dist/store.js";
import { exchange, PackError } from "../packages/pack/dist/wire.js";
import { clubMembers } from "../packages/channel-web/public/club-model.js";
import { profile } from "./fixtures.mjs";

const packet = (capability = "consult") => ({
  key: token(), traceId: randomUUID(), jobId: "j1", capability, op: "submit", goal: "Count the samples",
});
const busy = { errorCode: "busy" };

// Exercise the actual authenticated ingress. The receiver would run a simulated
// PA, but the entire burst should stop before any model or Worker is needed.
test("Mesh caps 30 distinct requests on one unlimited grant across grants and Workers", async t => {
  const directory = await mkdtemp(join(tmpdir(), "pasa-mesh-burst-"));
  const services = definePlugin({
    manifest: { id: "test-services", version: "1.0.0", apiVersion: "^1",
      provides: { [jobStoreKey]: "1.0.0", [jobExecutorKey]: "1.0.0" } },
    setup(ctx) {
      ctx.provide(jobStoreKey, {});
      ctx.provide(jobExecutorKey, { workers: [{ id: "qa", name: "QA", runtime: "test", capabilities: [] }] });
    },
  });
  const kernel = new Kernel([services, packPlugin({ directory })]);
  t.after(async () => { await kernel.stop(); await rm(directory, { recursive: true, force: true }); });
  await kernel.start(profile("test-services", "pack"));
  let calls = 0;
  kernel.get(packExecutorKey).mesh.attach({ async receive() { calls++; return "Sample reply"; } });
  const mesh = kernel.get(packKey);
  await mesh.act({ op: "configure", name: "Studio", host: "127.0.0.1", port: 0, enabled: true, discovery: false });
  const pair = async client => {
    const { code } = await mesh.act({ op: "invite", workerIds: ["qa"], policy: { consult: "owner", dispatch: "owner" } });
    const route = JSON.parse(Buffer.from(code.slice(6), "base64url"));
    const first = await exchange(route, { op: "pair", nodeId: route.nodeId, client, name: "Desk" });
    return [first, ...first.additional].map(({ id, secret, capability }) => frame =>
      exchange({ ...route, id, secret }, { ...frame, nodeId: route.nodeId, capability }));
  };
  const node = token();
  const [worker, consult] = await pair(node);
  const packets = Array.from({ length: 30 }, () => packet());
  const results = await Promise.allSettled(packets.map(consult));
  const pending = results.filter(r => r.status === "fulfilled");
  assert.equal(pending.length, 8);
  assert.ok(pending.every(r => r.value.status === "pending"));
  assert.ok(results.filter(r => r.status === "rejected").every(r => r.reason.errorCode === "busy"));
  const packetInQueue = packets[results.findIndex(r => r.status === "fulfilled")];
  const anotherGrant = (await pair(node))[1];
  for (const send of [worker, anotherGrant]) await assert.rejects(send(packet()), busy);
  assert.equal((await consult(packetInQueue)).status, "pending");
  assert.equal(mesh.pendingCount(), 8);
  assert.equal(mesh.snapshot().tasks.length, 8);
  assert.equal((await (await pair(token()))[1](packet())).status, "pending");
  assert.equal(calls, 0);
});

// The remaining checks use real persistent receipts with a controllable clock
// and a simulated PA. They do not depend on the transport's retry timing.
async function fixture(t, limits = {}, handlers = {}) {
  const directory = await mkdtemp(join(tmpdir(), "pasa-mesh-limits-"));
  const app = { changes: [], calls: [] };
  const access = {
    currentMember: () => true, canReply: () => true, admit: () => true, release() {},
    request: (grant, task, goal, signal) => ({ grant, task, goal, signal }),
    assess: async () => "owner",
    deliver(request) { app.calls.push(request); return handlers.deliver?.(request) ?? "Done"; },
  };
  const start = () => {
    app.db = new Ledger(directory, count => app.changes.push(count));
    app.inbox = new Inbox(app.db, access, readLimits(limits));
  };
  const stop = async () => { await app.inbox.close(); app.db.close(); };
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });
  start();
  app.restart = async () => { await stop(); start(); };
  app.link = (nodeId, consult = "owner", reply = "allow", remaining = unlimited) => {
    const id = token();
    app.db.save({ id, secret: secret(), name: "Desk", nodeId, capability: "consult", expiresAt: 0,
      duration: 0, remaining, policy: { consult, dispatch: "deny", reply } });
    return {
      send: (frame, op = "submit") => app.inbox.handle(app.db.grant(id), { ...frame, op }),
      remaining: () => app.db.grant(id).remaining,
    };
  };
  app.receipt = frame => app.db.tasks().find(task => task.traceId === frame.traceId);
  app.decide = (frame, decision) => {
    const { key, approvalId } = app.receipt(frame);
    app.inbox.decide({ key, approvalId, decision }, () => {});
  };
  return app;
}

test("pending limits survive restart and release slots on rejection, cancellation, revocation and expiry", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = await fixture(t, { pendingPerNode: 1, pendingTotal: 2 });
  const a = app.link(token(), "owner", "allow", 3), b = app.link(token()), c = app.link(token());
  const first = packet(), second = packet(), next = packet(), third = packet();
  assert.equal(a.send(first).status, "pending");
  assert.equal(b.send(second).status, "pending");
  const approvalId = app.receipt(first).approvalId;
  await app.restart();
  assert.throws(() => a.send(next), busy);
  assert.throws(() => c.send(third), busy);
  assert.equal(a.send(first).status, "pending");
  assert.equal(a.send(first, "status").status, "pending");
  assert.equal(app.receipt(first).approvalId, approvalId);
  assert.equal(a.remaining(), 2);
  assert.deepEqual(app.changes, [1, 2]);
  app.decide(first, "reject");
  assert.equal(a.send(first).status, "rejected");
  assert.equal(a.send(next).status, "pending");
  assert.equal(a.remaining(), 1);
  assert.equal(b.send(second, "cancel").status, "cancelled");
  assert.equal(b.send(second, "cancel").status, "cancelled");
  assert.equal(c.send(third).status, "pending");
  app.inbox.revoke(app.receipt(third).grantId);
  assert.equal(c.send(third).status, "revoked");
  t.mock.timers.tick(86_400_001);
  app.inbox.expire();
  assert.equal(app.db.pendingCount, 0);
  assert.equal(a.send(next).status, "expired");
  assert.equal(a.send(packet()).status, "pending");
  assert.equal(a.remaining(), 0);
  assert.equal(app.calls.length, 0);
});

test("rolling cap includes fresh cancellation tombstones and ignores retries even at capacity", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = await fixture(t, { perMinutePerNode: 2, perMinuteTotal: 3 });
  const node = token(), a = app.link(node), b = app.link(node, "owner", "allow", 3), c = app.link(token());
  const first = packet(), cancelled = packet(), third = packet();
  a.send(first);
  assert.equal(b.send(cancelled, "cancel").status, "cancelled");
  assert.throws(() => b.send(third), busy);
  assert.throws(() => a.send(packet(), "cancel"), busy);
  assert.equal(c.send(packet()).status, "pending");
  await app.restart();
  t.mock.timers.tick(59_999);
  assert.equal(a.send(first, "cancel").status, "cancelled");
  assert.equal(b.send(cancelled).status, "cancelled");
  assert.equal(b.send(cancelled, "cancel").status, "cancelled");
  assert.equal(b.send(third, "status").status, "resubmit");
  assert.throws(() => b.send(third), busy);
  assert.throws(() => c.send(packet()), busy);
  assert.equal(b.remaining(), 2);
  assert.equal(app.db.tasks().length, 3);
  t.mock.timers.tick(1);
  assert.equal(b.send(third).status, "pending");
  assert.equal(b.remaining(), 1);
});

test("different nodes progress in parallel and active limits apply to owner-approved work too", async t => {
  const gate = Promise.withResolvers();
  const app = await fixture(t, {}, { deliver: () => gate.promise });
  const node = token(), a = app.link(node, "allow"), same = app.link(node, "pa"), pending = app.link(node);
  const b = app.link(token(), "allow"), c = app.link(token(), "allow");
  const first = packet(), waiting = packet();
  try {
    assert.equal(a.send(first).status, "running");
    assert.equal(a.send(first).status, "running");
    assert.throws(() => same.send(packet()), busy);
    assert.equal(pending.send(waiting).status, "pending");
    const original = app.receipt(waiting);
    assert.throws(() => app.decide(waiting, "allow"), busy);
    assert.deepEqual(app.receipt(waiting), original);
    assert.equal(b.send(packet()).status, "running");
    assert.throws(() => c.send(packet()), busy);
    await settle();
    assert.equal(app.calls.length, 2);
  } finally { gate.resolve("Complete"); }
  await settle();
  app.decide(waiting, "allow");
  await settle();
  assert.equal(pending.send(waiting).status, "succeeded");
  assert.equal(app.calls.length, 3);
});

test("PA assessments and release reviews cannot overbook the last pending slot", async t => {
  const app = await fixture(t, { pendingPerNode: 1, pendingTotal: 1 });
  const a = app.link(token(), "pa", "owner"), b = app.link(token());
  const first = packet(), next = packet();
  assert.equal(a.send(first).status, "reviewing");
  assert.throws(() => b.send(next), busy);
  await settle();
  assert.equal(a.send(first).status, "pending");
  app.decide(first, "allow");
  assert.throws(() => b.send(next), busy);
  await settle();
  assert.equal(app.receipt(first).proposedReply, "Done");
  assert.throws(() => b.send(next), busy);
  app.decide(first, "allow");
  assert.equal(a.send(first).text, "Done");
  assert.equal(b.send(next).status, "pending");
  assert.equal(app.calls.length, 1);
});

test("interrupted work resumes on the same key without charging another quota or minute slot", async t => {
  let once = true;
  const app = await fixture(t, { perMinutePerNode: 1 }, { deliver({ signal }) {
    if (!once) return "Recovered";
    once = false;
    return new Promise(resolve => signal.addEventListener("abort", () => resolve("Ignored"), { once: true }));
  } });
  const a = app.link(token(), "allow", "allow", 2), first = packet();
  assert.equal(a.send(first).status, "running");
  await settle();
  await app.restart();
  assert.equal(a.send(first, "status").status, "resubmit");
  assert.throws(() => a.send(packet()), busy);
  assert.equal(a.send(first).status, "running");
  await settle();
  assert.equal(a.send(first).text, "Recovered");
  assert.equal(a.remaining(), 1);
  assert.equal(app.db.tasks().length, 1);
});

test("Mesh limit overrides are optional, partial, and reject malformed values", () => {
  assert.equal(readLimits('{"pendingPerNode":3}').pendingPerNode, 3);
  for (const value of ["bad", "null", "[]", { pending: 1 }, { activeTotal: 0 }, { perMinuteTotal: 0.5 }])
    assert.throws(() => readLimits(value), /PASA_MESH_LIMITS/);
});

test("Club distinguishes a busy peer from a broken connection after bounded retries", async t => {
  const { db } = await fixture(t);
  const id = token(), nodeId = token(), workerId = "pack." + id, traceId = randomUUID();
  const peer = { id, nodeId, workerId, name: "Studio", capability: "consult", expiresAt: 0, secret: secret() };
  const job = { id: "j1", traceId, workerId, goal: "Count the samples", status: "running", createdAt: Date.now() };
  const key = digest([workerId, traceId, job.id].join(":")).slice(0, 32);
  const task = { direction: "out", grantId: id, nodeId, key, jobId: job.id, traceId,
    capability: peer.capability, name: peer.name, updatedAt: Date.now(), status: "running" };
  db.save(peer);
  db.create(task, digest(job.goal));
  const sent = [];
  const outbox = new Outbox(db, { get: () => job }, () => true, async (_, request) => {
    sent.push(request.key);
    throw new PackError("busy");
  });
  await assert.rejects(outbox.execute(peer, task, job.goal, t.signal), /busy/);
  assert.deepEqual(sent, [key, key, key, key]);
  assert.equal(db.task(key).status, "busy");
  const [member] = clubMembers({ workers: [] }, { messages: [], jobs: [{ ...job, status: "interrupted" }],
    meshOutgoing: db.tasks() }, new Set());
  assert.match(member.sessions[0].turns[0].remoteStatus, /繁忙.*恢复原任务/);
});
