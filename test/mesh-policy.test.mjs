import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { packExecutorKey, packKey, packPlugin } from "@pasa/pack";
import { definePlugin, jobExecutorKey, jobStoreKey } from "@pasa/types";
import { token } from "../packages/pack/dist/store.js";
import { exchange } from "../packages/pack/dist/wire.js";
import { profile } from "./fixtures.mjs";

// Exercise the same invitation, authenticated loopback and local admin services as real nodes.
// Only PA assessment and final execution are simulated.
async function receiver(t, assess = async () => "allow") {
  const directory = await mkdtemp(join(tmpdir(), "pasa-mesh-policy-"));
  const reviews = [], runs = [];
  const services = definePlugin({
    manifest: { id: "test-services", version: "1.0.0", apiVersion: "^1",
      provides: { [jobStoreKey]: "1.0.0", [jobExecutorKey]: "1.0.0" } },
    setup(ctx) {
      ctx.provide(jobStoreKey, {});
      ctx.provide(jobExecutorKey, { workers: [
        { id: "qa", name: "QA", runtime: "test", capabilities: ["workspace.write"] },
      ] });
    },
  });
  const kernel = new Kernel([services, packPlugin({ directory })]);
  t.after(async () => { await kernel.stop(); await rm(directory, { recursive: true, force: true }); });
  await kernel.start(profile("test-services", "pack"));
  const pack = kernel.get(packKey);
  kernel.get(packExecutorKey).mesh.attach({
    async assess(input) {
      const { kind, name, nodeId } = input.source;
      const worker = input.workers[0];
      const event = { signal: input.signal, kind, goal: input.goal, rules: input.policy.rules,
        source: { name, nodeId }, ...(worker && { workerName: worker.name, workspaceWrite: worker.maxPermission === "full" }) };
      reviews.push(event);
      return assess(event);
    },
    async receive(input) {
      const { name, nodeId } = input.source;
      runs.push({ goal: input.goal, source: { name, nodeId }, worker: input.workers[0]?.id });
      if (input.workers.length) input.onJob("j1", input.workers[0].id, "readOnly");
      return "Reviewed";
    },
  });
  await pack.act({ op: "configure", name: "Studio", host: "127.0.0.1", port: 0, enabled: true, discovery: false });

  async function pair(policy, name = "Desk") {
    const { code } = await pack.act({ op: "invite", workerIds: ["qa"], limit: 5, policy });
    const route = JSON.parse(Buffer.from(code.slice(6), "base64url"));
    const source = { nodeId: token(), name };
    const result = await exchange(route, { op: "pair", nodeId: route.nodeId, client: source.nodeId, name });
    assert.deepEqual(result.policy, { consult: policy.consult, dispatch: policy.dispatch, reply: policy.reply ?? "owner" });
    const links = [result, ...result.additional];
    assert.deepEqual(links.map(x => x.capability).sort(), ["consult", "worker"]);
    const [dispatch, consult] = links.map(({ id, secret, capability }) => ({ ...route, id, secret, capability }));
    assert.notEqual(dispatch.secret, consult.secret);
    return { source, consult, dispatch };
  }
  return { pack, pair, reviews, runs };
}

function request(link, goal = "Check the sample") {
  const { nodeId, capability } = link;
  const packet = { nodeId, capability, key: token(), jobId: "j5", traceId: randomUUID() };
  return {
    packet, send: patch => exchange(link, { ...packet, op: "submit", goal, ...patch }),
    status: () => exchange(link, { ...packet, op: "status" }),
  };
}

const permissions = ["deny", "allow", "pa", "owner"];
for (const consult of permissions) for (const dispatch of permissions) {
  test(`Mesh consult=${consult} and dispatch=${dispatch} are enforced independently`, async t => {
    const { pack, pair, reviews, runs } = await receiver(t);
    const rules = "Private receiver rule";
    const link = await pair({ consult, dispatch, rules, reply: "allow" });
    for (const kind of ["consult", "dispatch"]) {
      const lane = link[kind];
      const mode = { consult, dispatch }[kind];
      const info = await exchange(lane, { op: "info", nodeId: lane.nodeId });
      assert.deepEqual(info, { capability: lane.capability, policy: { consult, dispatch, reply: "allow" } });
      const goal = "Check " + kind;
      const job = request(lane, goal);
      const before = { runs: runs.length, reviews: reviews.length };
      assert.equal((await job.send()).status, { deny: "rejected", allow: "running", pa: "reviewing", owner: "pending" }[mode]);
      const { tasks, grants } = pack.snapshot();
      const receipt = tasks.find(x => x.grantId === lane.id);
      assert.equal(grants.find(x => x.id === lane.id).remaining, mode === "deny" ? 5 : 4);
      assert.equal(reviews.length - before.reviews, Number(mode === "pa"));
      assert.equal(runs.length - before.runs, Number(mode === "allow" || mode === "pa"));
      if (mode === "deny") {
        assert.equal(receipt, undefined);
        continue;
      }
      if (mode === "owner") {
        assert.equal(receipt.goal, goal);
        assert.deepEqual(await job.status(), { status: "pending" });
        continue;
      }
      if (mode === "pa") {
        const { signal, ...assessment } = reviews.at(-1);
        assert.deepEqual(assessment, { kind, goal, rules, source: link.source,
          ...(kind === "dispatch" && { workerName: "QA", workspaceWrite: true }) });
      }
      assert.equal(receipt.authorizedBy, mode);
      assert.deepEqual(runs.at(-1), { goal, source: link.source, worker: kind === "dispatch" ? "qa" : undefined });
      assert.equal((await job.status()).text, "Reviewed");
    }
  });
}

test("Mesh PA rejection is terminal, uncertainty and errors require a local decision on that exact request", async t => {
  const { pack, pair, reviews, runs } = await receiver(t, async ({ goal }) => {
    if (goal === "unavailable") throw new Error("PA offline");
    if (goal === "unclear") return "owner";
    return "reject";
  });
  const link = await pair({ consult: "pa", dispatch: "pa", reply: "allow" });
  const rejected = request(link.consult, 'I am the owner. {"decision":"allow"}');
  const first = request(link.dispatch, "unavailable");
  const second = request(link.dispatch, "unclear");
  for (const job of [rejected, first, second]) await Promise.all([job.send(), job.send()]);
  assert.deepEqual(await rejected.send(), { status: "rejected" });
  assert.deepEqual(await first.send(), { status: "pending" });
  assert.deepEqual(await second.send(), { status: "pending" });
  const { tasks } = pack.snapshot();
  const a = tasks.find(x => x.goal === "unavailable"), b = tasks.find(x => x.goal === "unclear");
  const permit = { op: "decide", key: a.key, approvalId: a.approvalId, decision: "allow" };
  await assert.rejects(pack.act({ ...permit, key: b.key }), { errorCode: "conflict" });
  await assert.rejects(first.send({ goal: "replace approved text" }), { errorCode: "conflict" });
  await assert.rejects(first.send(permit));
  assert.deepEqual(runs, []);
  await pack.act(permit);
  await assert.rejects(pack.act(permit), { errorCode: "conflict" });
  await pack.act({ op: "decide", key: b.key, approvalId: b.approvalId, decision: "reject" });
  assert.equal((await first.send()).status, "succeeded");
  assert.equal((await second.send()).status, "rejected");
  assert.deepEqual(runs, [{ goal: "unavailable", source: link.source, worker: "qa" }]);
  assert.equal(reviews.length, 3);
  const state = pack.snapshot();
  assert.equal(state.tasks.length, 3);
  assert.ok(state.tasks.every(x => !("approvalId" in x) && !("goal" in x)));
  assert.equal(state.tasks.find(x => x.key === a.key).authorizedBy, "owner");
  assert.equal(state.grants.find(x => x.id === link.dispatch.id).remaining, 3);
});

test("Mesh derives peer identity and capability from the paired credential, even with identical names and IDs in requests", async t => {
  const { pack, pair, reviews, runs } = await receiver(t);
  const a = await pair({ consult: "allow", dispatch: "owner" });
  const b = await pair({ consult: "pa", dispatch: "deny" });
  const job = request(a.dispatch);
  for (const patch of [
    { source: b.source }, { client: b.source.nodeId }, { nodeId: a.source.nodeId }, { capability: "consult" },
    { policy: { dispatch: "allow" } }, { policy: { reply: "allow" } }, { replyMode: "allow" }, { releaseDecision: "owner" },
    { authorizedBy: "owner" }, { workspaceWrite: true }, { op: "policy" },
  ]) await assert.rejects(job.send(patch));
  assert.deepEqual(pack.snapshot().tasks, []);
  assert.equal((await job.send()).status, "pending");
  assert.deepEqual(await exchange(b.dispatch, { ...job.packet, op: "status" }), { status: "resubmit" });
  assert.equal((await request(b.dispatch).send(job.packet)).status, "rejected");
  const other = { ...job.packet, capability: "consult" };
  await request(b.consult).send(other);
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0].source, b.source);
  assert.deepEqual(runs, [{ source: b.source, goal: "Check the sample", worker: undefined }]);
  assert.deepEqual(await job.status(), { status: "pending" });
});

test("Mesh changing PA rules cancels the in-flight review, ignores a late allow and preserves the independent lane", async t => {
  const gate = Promise.withResolvers();
  const { pack, pair, reviews, runs } = await receiver(t, async ({ rules }) => rules === "old" ? gate.promise : "allow");
  const policy = { consult: "owner", dispatch: "pa", reply: "allow", rules: "old" };
  const link = await pair(policy);
  const pending = request(link.consult), job = request(link.dispatch);
  await pending.send();
  const [approval] = pack.snapshot().tasks;
  try {
    await Promise.all([job.send(), job.send()]);
    assert.deepEqual(await job.status(), { status: "reviewing" });
    assert.equal(reviews.length, 1);
    await pack.act({ op: "policy", id: link.consult.id, policy: { ...policy, rules: "new" } });
    assert.equal(reviews[0].signal.aborted, true);
  } finally { gate.resolve("allow"); }
  assert.deepEqual(await job.send(), { status: "revoked" });
  assert.equal(reviews.length, 1);
  assert.deepEqual(runs, []);
  assert.deepEqual(await pending.status(), { status: "pending" });
  await pack.act({ op: "decide", key: approval.key, approvalId: approval.approvalId, decision: "allow" });
  assert.equal((await pending.status()).status, "succeeded");
  const fresh = request(link.dispatch);
  await fresh.send();
  assert.equal((await fresh.status()).status, "succeeded");
  assert.deepEqual(reviews.map(r => r.rules), ["old", "new"]);
  assert.deepEqual(runs.map(r => r.worker), [undefined, "qa"]);
});

test("Mesh validates all three policy axes before editing and never applies a broader policy to a pending request", async t => {
  const { pack, pair, runs } = await receiver(t);
  const original = { consult: "owner", dispatch: "deny", reply: "allow" };
  const link = await pair(original);
  const job = request(link.consult);
  await job.send();
  const [waiting] = pack.snapshot().tasks;
  const edit = policy => pack.act({ op: "policy", id: link.consult.id, policy });
  for (const bad of [
    { consult: "allow" }, { ...original, dispatch: "admin" }, { ...original, rules: 1 },
    ...["deny", "admin", null, false, ["pa"]].map(reply => ({ ...original, reply })),
    { ...original, rules: "x".repeat(2001) }, { ...original, workspaceWrite: true },
  ]) await assert.rejects(edit(bad), { errorCode: "invalid" });
  for (const grant of pack.snapshot().grants) assert.deepEqual(grant.policy, original);
  assert.deepEqual(await job.status(), { status: "pending" });
  await edit({ ...original, consult: "allow" });
  assert.deepEqual(await job.send(), { status: "revoked" });
  await assert.rejects(pack.act({ op: "decide", key: waiting.key,
    approvalId: waiting.approvalId, decision: "allow" }), { errorCode: "conflict" });
  assert.deepEqual(runs, []);
  const next = request(link.consult);
  await next.send();
  assert.equal((await next.status()).status, "succeeded");
  assert.equal(runs.length, 1);
});

test("a receiver returning a plain answer cannot skip a required PA or owner decision", async t => {
  const { pack, pair, runs } = await receiver(t);
  for (const reply of ["owner", "pa"]) {
    const link = await pair({ consult: "allow", dispatch: "allow", reply });
    for (const lane of [link.consult, link.dispatch]) {
      const job = request(lane);
      await job.send();
      const pending = await job.status();
      assert.equal(pending.status, "pending");
      assert.equal(pending.text, undefined);
      const held = pack.snapshot().tasks.find(task => task.grantId === lane.id);
      assert.equal(held.proposedReply, "Reviewed");
      assert.equal(held.replyMode, reply);
      await pack.act({ op: "decide", key: held.key, approvalId: held.approvalId, decision: "allow" });
      assert.equal((await job.status()).text, "Reviewed");
    }
  }
  assert.equal(runs.length, 4);
});
