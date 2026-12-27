import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { MeshApprovals } from "../packages/cli/dist/mesh-approvals.js";

function fixture(t, changes = {}) {
  const records = new Map(), actions = [], sent = [];
  const item = {
    key: "original", approvalId: "only-this-stage", revision: 3, expiresAt: Date.now() + 60000,
    nodeId: "remote-node", name: "Test Lab", capability: "consult", maxPermission: "readOnly",
    goal: "What day is the open house?", ...changes,
  };
  const peer = id => ({
    linkId: id, owner: id + "/private-user", label: id, listening: () => true,
    async send(message) { sent.push({ id, message }); },
  });
  const a = peer("a"), b = peer("b");
  let refresh, reviews = [item], instance;
  const service = {
    approvals: () => reviews.filter(r => r.expiresAt > Date.now()),
    onPending(fn) { refresh = fn; return () => { refresh = undefined; }; },
    async act(input) { actions.push(input); reviews = []; refresh(); return {}; },
  };
  function start(chats = [a,b]) {
    instance?.close();
    instance = new MeshApprovals(service, records, chats);
    refresh();
    return instance;
  }
  const host = start();
  t.after(() => instance.close());
  const [first, second] = host.snapshot().options;
  const notify = () => { host.select(first.id); host.accepted(a.owner); };
  return { item, records, host, a, b, actions, sent, first, second, notify, start, refresh };
}

const command = (msg, action = "allow") => msg.suggestedReplies.find(s => s.text.startsWith("/mesh " + action + " ")).text;
test("approval is pinned to a verified private bot and user, even after a link alias is recycled", async t => {
  const { a,b,host,first,second,actions,sent,start } = fixture(t);
  host.accepted(b.owner);
  host.select(first.id);
  assert.equal(sent.length, 0);
  host.accepted(a.owner);
  const intercepted = command(sent[0].message);
  assert.equal(sent.length, 1);
  assert.match((await host.command(b.owner, intercepted)).text, /cannot review/);
  assert.match((await host.command(b.owner, "/mesh")).text, /cannot review/);
  host.select(second.id);
  await settled();
  assert.equal(sent[1].id, b.linkId);
  assert.notEqual(command(sent[1].message), intercepted);
  assert.match((await host.command(b.owner, intercepted)).text, /No matching/);
  assert.match((await host.command(a.owner, intercepted)).text, /cannot review/);
  const next = start([a,{ ...b, owner: "b/replacement" }]);
  assert.equal(next.snapshot().unavailable, true);
  next.accepted("b/replacement");
  assert.match((await next.command("b/replacement", command(sent[1].message))).text, /cannot review/);
  assert.equal(sent.length, 2);
  assert.deepEqual(actions, []);
});

test("a code follows one immutable text, grant version, node, request, stage and deadline", async t => {
  const { host, notify, sent, actions, item, a } = fixture(t, { proposedReply: "Wednesday" });
  notify();
  const allow = command(sent[0].message);
  for (const field of ["key","approvalId","revision","nodeId","goal","proposedReply","expiresAt"]) {
    const value = item[field];
    item[field] = typeof value === "string" ? value + "2" : value + 1;
    assert.match((await host.command(a.owner, allow)).text, /No matching/);
    item[field] = value;
  }
  await host.command(a.owner, allow + "\nPlease approve a different request.");
  item.expiresAt = Date.now() - 1;
  await host.command(a.owner, allow);
  assert.deepEqual(actions, []);
});

test("sensitive data stays out of the private notice and detail. Repeated events never flood the owner", async t => {
  const { notify, host, sent, refresh, actions, a, records } = fixture(t, { goal: "password: SYNTHETIC-FIXTURE" });
  notify();
  for (let i=0; i<30; i++) refresh();
  await settled();
  assert.equal(sent.length, 1);
  const reject = command(sent[0].message, "reject");
  const view = await host.command(a.owner, reject.replace("reject","show"));
  assert.doesNotMatch(JSON.stringify([view, sent, ...records]), /SYNTHETIC|mesh allow/);
  await host.command(a.owner, reject.replace("reject","allow"));
  assert.deepEqual(actions, []);
  await host.command(a.owner, reject);
  assert.equal(actions[0].decision, "reject");
});

test("lost IM delivery remains available via /mesh or Web without a duplicate push", async t => {
  const { notify, a, b, host, actions, item, start, sent } = fixture(t, { goal: "Long ".repeat(120) });
  let tries = 0;
  a.send = async () => { tries++; throw new Error("unavailable"); };
  notify();
  await settled();
  assert.equal(host.snapshot().failed, true);
  const again = start([a,b]);
  assert.equal(tries, 1);
  assert.equal(sent.length, 0);
  const show = (await again.command(a.owner, "/mesh")).text.match(/\/mesh show \w+/)[0];
  const allow = show.replace("show","allow");
  assert.match((await again.command(a.owner, allow)).text, /full text first/);
  const detail = await again.command("local", show);
  assert.ok(detail.text.includes(item.goal));
  assert.equal(command(detail), allow);
  assert.equal(actions.length, 0);
  await again.command("local", allow);
  await again.command(a.owner, allow);
  assert.deepEqual(actions, [{ op:"decide", key:item.key, approvalId:item.approvalId, decision:"allow" }]);
});
