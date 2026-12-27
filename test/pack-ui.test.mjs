import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";

// Exercise the same DOM actions as Mesh, without a network listener or a live profile.
async function view(t, respond) {
  globalThis.window = {};
  globalThis.location = { hash: "#mesh" };
  globalThis.Option = class { constructor(label, value) { this.label = label; this.value = value; } };
  t.after(() => { delete globalThis.document; delete globalThis.Option; delete globalThis.window; delete globalThis.location; });
  const { mountMesh } = await import("../packages/channel-web/public/pack.js");
  const downloads = [];
  function el(tag, cls, ...children) {
    const node = {
      tag, cls, value: "", style: {}, attrs: {}, setAttribute(key, val) { this.attrs[key] = val; },
      removeAttribute(key) { delete this.attrs[key]; }, scrollIntoView() {}, focus() { this.focused = true; },
      click() { downloads.push({ name: this.download, url: this.href }); },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      append(...items) {
        for (const item of items) {
          if (item && typeof item === "object") item.parentElement = this;
          this.children.push(item);
        }
      },
      get childElementCount() { return this.children.length; },
      *descendants() {
        yield this;
        for (const child of this.children) if (child?.descendants) yield* child.descendants();
      },
      querySelector(tag) { return [...this.descendants()].find(node => node.tag === tag); },
    };
    node.replaceChildren(...children);
    return node;
  }
  globalThis.document = { createElementNS: (_, tag) => el(tag) };
  const root = el("section"), calls = [], drafts = [], links = [], toasts = [];
  const ctx = {
    el, div: (cls, ...items) => el("div", cls, ...items), hint: text => el("span", "hint", text), icon: id => id, toast: text => toasts.push(text),
    badge: text => text, status: text => text, link: url => links.push(url),
    button: (cls, onclick, ...items) => Object.assign(el("button", cls, ...items), { onclick }),
    fill: text => drafts.push(text),
  };
  const state = {
    nodeId: "aaa", name: "Node A", enabled: true, canAccept: true, discovery: false, host: "127.0.0.1", port: 43938,
    addresses: ["127.0.0.1"], tasks: [], grants: [], peers: [],
  };
  const expiresAt = Date.now() + 600000;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const action = options.body && JSON.parse(options.body);
    calls.push({ url, action });
    const response = respond?.(action, state);
    if (response) return response;
    if (action?.op === "invite") {
      state.grants = [{ id: "one", expiresAt, capability: action.capability ?? (action.workerIds?.length ? "worker" : "consult"), policy: action.policy, hubId: action.via === "hub" ? state.hub.id : undefined }];
      if (state.grants[0].capability === "worker") {
        const ids = action.workerIds ?? [action.workerId];
        const names = ids.map(id => state.workers.find(worker => worker.id === id).name);
        Object.assign(state.grants[0], { targetId: action.workerId, workerName: names.join(", ") });
      }
      return Response.json({ ...state, code: "one-time", inviteId: "one" });
    }
    if (action?.op === "download") return Response.json({ name: "pasa-j2.txt", text: "草稿\n<strong>Text</strong>" });
    if (action?.op === "scan") return Response.json({ ...state,
      candidates: [{ host: "127.0.0.1", port: 43939, name: "Node B", source: "lan" }] });
    if (action?.op === "join") state.peers = [{ id: "two", nodeId: "bbb", name: "Node B", capability: "draft",
      host: "127.0.0.1", port: 43939, workerId: "pack.bbb", expiresAt }];
    return Response.json(state);
  });
  const close = mountMesh(root, ctx);
  t.after(close);
  await setImmediate();
  const find = match => [...root.descendants()].find(match);
  const click = label => find(node => node.tag === "button" && node.children.some(child => child === label || child?.children?.includes(label))).onclick();
  return { root, ctx, state, find, click, close, downloads, calls, drafts, links, toasts };
}

function toggle(box, value = true) {
  box.checked = value;
  box.onchange();
}

test("Mesh approval chat requires an explicit choice and never falls back to another bot", async t => {
  const { state, find, click, calls } = await view(t, (action, state) => {
    if (action?.op === "approvalChannel") Object.assign(state.approvalChannel, { id: action.id, unavailable: false });
  });
  click("Node settings");
  const panel = find(node => node.cls === "mx-approval-channel");
  assert.equal(panel.hidden, true);
  const route = state.approvalChannel = { id: "", options: [], failed: false, unavailable: false };
  await click("Refresh");
  const select = panel.querySelector("select");
  const save = panel.querySelector("button");
  const notice = panel.querySelector("p");
  assert.equal(panel.hidden, false);
  assert.equal(select.value, "");
  assert.ok(select.disabled && save.disabled);
  route.options = [{ id: "one", label: "Private chat", verified: false }, { id: "two", label: "Another bot", verified: true }];
  await click("Refresh");
  assert.equal(select.value, "");
  assert.equal(select.disabled, false);
  select.value = "one";
  select.onchange();
  assert.match(notice.textContent, /until verified/);
  assert.equal(save.disabled, false);
  route.options[0].verified = true;
  await click("Refresh");
  assert.equal(select.value, "one");
  assert.equal(calls.some(call => call.action), false);
  await click("Save approval settings");
  assert.deepEqual(calls.at(-1).action, { op: "approvalChannel", id: "one" });
  assert.match(notice.textContent, /\/mesh/);
  assert.ok(save.disabled);
  route.failed = true;
  await click("Refresh");
  assert.match(notice.textContent, /Delivery failed/);
  route.options.shift();
  route.unavailable = true;
  await click("Refresh");
  assert.equal(select.value, "one");
  assert.ok(select.children.find(option => option.value === "one").disabled);
  assert.match(notice.textContent, /unavailable/);
  select.value = "";
  select.onchange();
  await click("Save approval settings");
  assert.deepEqual(calls.at(-1).action, { op: "approvalChannel", id: "" });
  assert.equal(select.value, "");
  assert.ok(save.disabled);
});

test("Mesh keeps invitations in the current view and opens a PA draft without dispatching", async t => {
  const { root, state, find, click, close, downloads, calls, drafts, links } = await view(t);
  assert.deepEqual(calls, [{ url: "/api/mesh", action: undefined }]);
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", via: "direct", policy: { consult: "allow", dispatch: "deny", reply: "owner" }, workerIds: [] });
  const issued = find(node => node.readOnly);
  assert.equal(issued.value, "one-time");
  await click("Find devices");
  find(node => node.cls === "pk-candidate").onclick();
  const join = find(node => node.cls === "pk-join");
  const code = join.querySelector("input");
  code.value = " other-code ";
  join.querySelector("details").open = false;
  join.onsubmit({ preventDefault() {} });
  await setImmediate();
  assert.deepEqual(calls.at(-1).action, { op: "join", code: "other-code" });
  assert.equal(code.value, "");
  assert.ok(find(node => node.children.includes("Node B · Draft a text file")));
  click("Ask PA");
  assert.deepEqual(drafts, ["/job --worker pack.bbb "]);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.url === "/api/mesh"));
  Object.assign(state.grants[0], { nodeId: "ccc", name: "Node C" });
  state.tasks = ["in", "out"].map(direction => ({
    key: direction, direction, nodeId: "bbb", capability: "draft", hasArtifact: true, jobId: direction === "in" ? "j1" : "j2",
    status: "succeeded", traceId: direction, updatedAt: Date.now(),
  }));
  await click("Refresh");
  assert.equal(issued.value, "");
  assert.deepEqual(links, ["tasks/j2", "sessions/out"]);
  const downloadButtons = () => [...root.descendants()].filter(n => n.children.includes("Download .txt"));
  assert.equal(downloadButtons().length, 1);
  assert.deepEqual(downloads, []);
  let file;
  t.mock.method(URL, "createObjectURL", blob => { file = blob; return "blob:demo"; });
  await click("Download .txt");
  assert.deepEqual(calls.at(-1).action, { op: "download", key: "out" });
  assert.deepEqual(downloads, [{ name: "pasa-j2.txt", url: "blob:demo" }]);
  assert.equal(file.type, "text/plain;charset=utf-8");
  assert.equal(await file.text(), "草稿\n<strong>Text</strong>");
  assert.equal(downloadButtons().length, 1);
  find(node => node.cls === "mx-peer" && node.title.startsWith("Node B")).onclick();
  assert.ok(find(node => node.children.includes("Ask PA")));
  const completed = state.tasks[1];
  state.tasks = [{ ...completed, status: "failed" }, { ...completed, hasArtifact: false }, { ...completed, capability: "consult" }];
  state.canAccept = false;
  await click("Refresh");
  assert.equal(downloadButtons().length, 0);
  assert.equal(find(node => node.cls === "pk-receiver").hidden, true);
  assert.equal(join.hidden, false);
  state.enabled = false;
  await click("Refresh");
  assert.equal(join.hidden, true);
  assert.equal(find(node => node.children.includes("Ask PA")), undefined);
  assert.ok(find(node => node.children.includes("Disconnect")));
  state.enabled = true;
  state.canAccept = true;
  await click("Refresh");
  const capability = find(node => node.cls === "pk-capability");
  capability.value = "draft";
  capability.onchange();
  await click("Create invitation");
  assert.equal(calls.at(-1).action.capability, "draft");
  assert.ok(find(node => node.children.includes("Pending invitation · Draft a text file")));
  close();
  assert.equal(capability.value, "policy");
  assert.equal(issued.value, "");
  assert.equal(root.childElementCount, 0);
});

test("Mesh shares a specific local Worker and keeps its identity through discovery, pairing, PA and task history", async t => {
  const editor = { name: "Editor", runtime: "codex", id: "copy" };
  const reviewer = { name: "Editor", runtime: "claude", id: "review" };
  const { state, find, click, calls, drafts } = await view(t);
  state.hub = { id: "hub", status: "online", nodes: [{ nodeId: "bbb", name: "Node B" }] };
  state.workers = [editor, reviewer];
  await click("Refresh");
  const capability = find(node => node.cls === "pk-capability");
  const target = find(node => node.cls === "pk-worker");
  const create = find(node => node.children.includes("Create invitation"));
  assert.equal(capability.value, "policy");
  assert.equal(target.hidden, true);
  const dispatch = find(node => node.cls === "mx-dispatch");
  dispatch.value = "allow";
  dispatch.onchange();
  assert.equal(create.disabled, true);
  assert.equal(target.hidden, false);
  assert.ok(find(node => node.cls === "pk-engine" && node.children.includes("claude")));
  assert.ok(find(node => node.cls === "pk-engine" && node.children.includes("codex")));
  assert.match(find(node => node.className === "hint pk-share-note").textContent, /trusted nodes.*workspace.*permissions/);
  const box = id => find(node => node.type === "checkbox" && node.value === id);
  toggle(box("review"));
  state.workers.reverse();
  await click("Refresh");
  assert.equal(box("review").checked, true);
  assert.equal(box("copy").checked, false);
  assert.equal(create.disabled, false);
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", via: "hub", policy: { consult: "allow", dispatch: "allow", reply: "owner" }, workerIds: ["review"] });
  assert.ok(find(node => node.children.includes("Pending invitation · Worker · Editor")));
  const grant = state.grants[0];
  Object.assign(grant, { targetId: "review", nodeId: "bbb", name: "Node B", expiresAt: 0, remaining: -1 });
  state.peers = [{ id: "other", nodeId: "bbb", name: "Node B", workerId: "pack.xyz", workerName: "Writer", capability: "worker", hubId: "hub" }];
  state.tasks = [{ direction: "in", nodeId: "bbb", name: "Node B", traceId: "123", status: "running", capability: "worker", workerName: "Editor", updatedAt: Date.now() }];
  await click("Refresh");
  assert.equal(find(node => node.readOnly).value, "");
  assert.equal(capability.value, "policy");
  assert.equal(box("review").checked, false);
  find(node => node.cls === "mx-peer").onclick();
  assert.ok(find(node => node.children.includes("Node B · Worker · Editor")));
  assert.ok(find(node => node.children.includes("Node B · Worker · Writer")));
  const hasHint = pattern => find(node => node.cls === "hint" && pattern.test(node.children[0]));
  assert.ok(hasHint(/review.*Unlimited requests/));
  assert.ok(hasHint(/^Worker · Editor ·/));
  assert.ok(hasHint(/^No expiry$/));
  assert.equal(hasHint(/1970/), undefined);
  assert.equal(hasHint(/Invalid Date/), undefined);
  const posted = calls.length;
  await click("Ask PA");
  assert.deepEqual(drafts, ["/job --worker pack.xyz "]);
  assert.equal(calls.length, posted);
  state.grants[0].remaining = 0;
  await click("Refresh");
  assert.ok(hasHint(/No requests left/));
  assert.equal(hasHint(/Unlimited requests/), undefined);
});

test("one explicit selection shares multiple Workers without including later arrivals, and pairs independently", async t => {
  const { state, find, click, calls, toasts, drafts } = await view(t, (action, state) => {
    if (action?.op === "join") {
      state.peers = state.workers.slice(0, 2).map(worker => ({
        id: worker.id, workerId: "pack." + worker.id, workerName: worker.name, capability: "worker", nodeId: "bbb",
        name: "Node B", host: "127.0.0.1", port: 41000, expiresAt: 0,
      }));
      return Response.json(state);
    }
  });
  state.workers = ["One", "Two"].map(id => ({ id, name: id, runtime: "inherit" }));
  await click("Refresh");
  const dispatch = find(node => node.cls === "mx-dispatch");
  dispatch.value = "allow";
  dispatch.onchange();
  const all = find(node => node.children.includes("Select all")).querySelector("input");
  assert.equal(all.checked, false);
  toggle(all);
  state.workers.push({ id: "Three", name: "Three", runtime: "codex" });
  await click("Refresh");
  assert.equal(all.checked, false);
  assert.equal(all.indeterminate, true);
  assert.equal(find(node => node.value === "Three").checked, false);
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", via: "direct", policy: { consult: "allow", dispatch: "allow", reply: "owner" }, workerIds: ["One", "Two"] });
  assert.ok(find(node => node.children.includes("Pending invitation · Worker · One, Two")));
  const join = find(node => node.cls === "pk-join");
  join.querySelector("input").value = "invite";
  join.onsubmit({ preventDefault() {} });
  await setImmediate();
  assert.match(toasts.at(-1), /Connected 2 remote Workers/);
  assert.deepEqual(drafts, []);
  const second = find(node => node.children.includes("Node B · Worker · Two")).parentElement.parentElement;
  second.querySelector("button").onclick();
  assert.deepEqual(drafts, ["/job --worker pack.Two "]);
});

test("Mesh does not substitute a Worker after a refresh or leak its ID into a text invitation", async t => {
  const { state, find, click, calls } = await view(t);
  const capability = find(node => node.cls === "pk-capability");
  const create = find(node => node.children.includes("Create invitation"));
  state.workers = [{ name: "Bot", runtime: "codex", id: "old" }];
  state.canAccept = false;
  await click("Refresh");
  assert.equal(find(node => node.cls === "pk-receiver").hidden, false);
  assert.equal(capability.value, "policy");
  toggle(find(node => node.value === "old"));
  assert.equal(create.disabled, false);
  state.workers[0].workspaceWrite = true;
  await click("Refresh");
  assert.ok(find(node => node.cls === "pk-engine" && node.children.includes("Write")));
  assert.equal(find(node => node.value === "old").checked, false);
  assert.equal(create.disabled, true);
  toggle(find(node => node.value === "old"));
  state.grants = [{ id: "first", name: "One", nodeId: "one", capability: "worker", workerName: "Bot", workspaceWrite: true }];
  state.peers = [{ id: "second", name: "Two", nodeId: "two", capability: "worker", workerName: "Reviewer", workspaceWrite: true }];
  state.workers[0].id = "new";
  await click("Refresh");
  find(node => node.cls === "mx-peer").onclick();
  assert.ok(find(node => node.children.includes("One · Worker · Bot · Write")));
  find(node => node.cls === "mx-peer" && node.title.startsWith("Two")).onclick();
  assert.ok(find(node => node.children.includes("Two · Worker · Reviewer · Write")));
  assert.equal(find(node => node.value === "new").checked, false);
  assert.equal(create.disabled, true);
  state.canAccept = true;
  await click("Refresh");
  toggle(find(node => node.value === "new"));
  capability.value = "draft";
  capability.onchange();
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", capability: "draft", via: "direct", reply: "owner" });
});

test("workspace writes require an explicit Codex Worker and reset on runtime change", async t => {
  const { ctx } = await view(t);
  const { workerWriteToggle } = await import("../packages/channel-web/public/crew.js");
  const original = { id: "scout", name: "Scout", instructions: "Run tests", runtime: "codex", cwd: "project", memoryReview: false };
  const worker = { ...original };
  const label = workerWriteToggle(ctx, worker);
  const input = label.querySelector("input");
  assert.equal(label.hidden, false);
  assert.equal(input.name, "workspaceWrite");
  assert.equal(input.checked, false);
  toggle(input);
  assert.deepEqual(worker, { ...original, workspaceWrite: true });
  assert.equal(workerWriteToggle(ctx, { ...worker }).querySelector("input").checked, true);
  for (const changes of [{ runtime: "claude" }, { runtime: "inherit" }, { runtime: "deepseek" }, { webSearch: true }]) {
    Object.assign(worker, changes);
    label.update();
    assert.equal(label.hidden, true);
    assert.equal(input.disabled, true);
    assert.equal(input.checked, false);
    assert.equal(worker.workspaceWrite, undefined);
    delete worker.webSearch;
    worker.runtime = "codex";
    label.update();
    assert.equal(label.hidden, false);
    assert.equal(input.checked, false);
    toggle(input);
    toggle(input, false);
    assert.deepEqual(worker, original);
    toggle(input);
  }
});

test("Mesh keeps optional limits through refresh and resets them after pairing", async t => {
  const { state, find, click, calls } = await view(t);
  const limits = find(node => node.cls === "pk-limits");
  const hours = find(node => node.max === 8760);
  const requests = find(node => node.max === 10000);
  assert.equal(hours.min, 0);
  assert.equal(requests.min, 0);
  limits.open = true;
  hours.value = "36";
  requests.value = "7";
  limits.oninput();
  await click("Refresh");
  assert.match(limits.querySelector("summary").textContent, /36 hours.*7 requests/);
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", via: "direct", policy: { consult: "allow", dispatch: "deny", reply: "owner" }, workerIds: [], hours: 36, limit: 7 });
  assert.equal(find(node => node.cls === "pk-pick").hidden, true);
  state.grants[0].nodeId = "abc";
  await click("Refresh");
  assert.equal(find(node => node.cls === "pk-pick").hidden, false);
  assert.equal(limits.open, false);
  assert.equal(hours.value, "");
  assert.equal(requests.value, "");
  hours.value = requests.value = "0";
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", via: "direct", policy: { consult: "allow", dispatch: "deny", reply: "owner" }, workerIds: [] });
});

test("hub membership discovers nodes without granting access and keeps the pairing route explicit", async t => {
  const node = { name: "Garden", nodeId: "garden-id" };
  const hub = { id: "first", host: "pack.example.test", port: 43940, status: "online", nodes: [node] };
  const invite = "pasa1." + Buffer.from(JSON.stringify({ hubId: hub.id, nodeId: node.nodeId })).toString("base64url");
  const { state, find, click, close, calls, drafts } = await view(t, (action, state) => {
    if (action?.op === "hub") {
      if (action.code !== "pasahub1.sample") return Response.json({ errorCode: "denied", error: action.code }, { status: 400 });
      state.hub = hub;
    }
    if (action?.op === "leaveHub") delete state.hub;
    if (action?.op === "join" && action.code === invite) {
      state.peers = [{ ...node, id: "peer", hubId: hub.id, workerId: "pack.abc", capability: "consult", expiresAt: Date.now() + 600000 }];
      return Response.json(state);
    }
  });
  const hubForm = find(item => item.cls?.includes("pk-hub-form"));
  const secret = hubForm.querySelector("input");
  const via = find(item => item.cls === "pk-via");
  const join = find(item => item.cls === "pk-join");
  const code = join.querySelector("input");
  const controls = label => find(item => item.children.includes(label));
  const event = { preventDefault() {} };
  assert.equal(secret.type, "password");
  assert.equal(secret.autocomplete, "off");
  assert.equal(via.hidden, true);
  secret.value = "rejected-code";
  await hubForm.onsubmit(event);
  assert.equal(secret.value, "");
  assert.equal(find(item => item.cls === "pk-alert").textContent, "The hub rejected this join code. Ask for a new one.");
  secret.value = " pasahub1.sample ";
  await hubForm.onsubmit(event);
  assert.deepEqual(calls.at(-1).action, { op: "hub", code: "pasahub1.sample" });
  assert.equal(secret.value, "");
  assert.equal(hubForm.hidden, true);
  assert.equal(via.value, "hub");
  assert.equal(controls("Ask PA"), undefined);
  const before = calls.length;
  find(item => item.cls === "pk-hub-peer").onclick();
  code.value = "pasahub1.sample";
  join.onsubmit(event);
  assert.equal(code.value, "");
  assert.equal(calls.length, before);
  assert.equal(code.focused, true);
  assert.deepEqual(drafts, []);
  await click("Create invitation");
  assert.equal(calls.at(-1).action.via, "hub");
  state.grants[0].nodeId = node.nodeId;
  await click("Refresh");
  via.value = "direct";
  via.onchange();
  await click("Refresh");
  await click("Create invitation");
  assert.equal(calls.at(-1).action.via, "direct");
  await click("Find devices");
  find(item => item.cls === "pk-candidate").onclick();
  const address = join.querySelector("details");
  assert.equal(address.open, true);
  code.value = invite;
  code.oninput();
  assert.equal(address.open, false);
  assert.equal(address.querySelector("input").value, "");
  join.onsubmit(event);
  await setImmediate();
  assert.deepEqual(calls.at(-1).action, { op: "join", code: invite });
  assert.ok(controls("Ask PA"));
  hub.nodes = [];
  await click("Refresh");
  assert.equal(controls("Ask PA"), undefined);
  assert.ok(controls("No other nodes online."));
  hub.nodes = [node];
  await click("Refresh");
  assert.ok(controls("Ask PA"));
  await click("Leave hub");
  assert.deepEqual(calls.at(-1).action, { op: "leaveHub" });
  assert.equal(controls("Ask PA"), undefined);
  assert.ok(controls("Disconnect"));
  assert.equal(via.value, "direct");
  state.hub = { ...hub, id: "another" };
  await click("Refresh");
  assert.equal(controls("Ask PA"), undefined);
  assert.ok(find(item => item.children.some(text => typeof text === "string" && text.includes("Original hub disconnected"))));
  state.grants = [];
  for (const status of ["connecting", "offline", "denied", "conflict", "disabled"]) {
    state.hub = { ...hub, status };
    await click("Refresh");
    assert.equal(controls("Ask PA"), undefined);
    assert.equal(find(item => item.cls === "pk-hub-peer"), undefined);
    assert.equal(controls("Create invitation").disabled, true);
    via.value = "direct";
    via.onchange();
    assert.equal(controls("Create invitation").disabled, false);
    via.value = "hub";
  }
  await click("Leave hub");
  secret.value = "pending-code";
  close();
  assert.equal(secret.value, "");
});

test("Club keeps a Mesh delegation read-only and distinct from a removed local Worker", async () => {
  const { clubMembers } = await import("../packages/channel-web/public/club-model.js");
  const workerId = "pack." + "a".repeat(32);
  const jobs = [{ id: "j1", workerId, goal: "Check the memo", status: "running", traceId: "abc" }];
  const [member] = clubMembers({ workers: [] }, { jobs, messages: [] }, new Set());
  assert.equal(member.worker.runtime, "pack");
  assert.equal(member.worker.id, workerId);
  assert.equal(member.worker.name, "Mesh · aaaaaaaa");
  assert.equal(member.running, 1);
  const packNames = { [workerId]: "Garden" };
  const [paired] = clubMembers({ workers: [] }, { jobs, messages: [], packNames }, new Set());
  assert.equal(paired.worker.name, "Mesh · Garden");
  assert.equal(paired.worker.id, workerId);
  assert.deepEqual(clubMembers({ workers: [] }, { jobs: [], messages: [], packNames }, new Set()), []);
});

test("Mesh can opt in to read-only specialists without granting dispatch", async t => {
  const { state, click, calls, find } = await view(t);
  state.workers = [{ name: "Pilot", id: "pilot", runtime: "codex", workspaceWrite: true }];
  await click("Refresh");
  click("Pair node");
  const knowledge = find(item => item.children.includes("Let PA consult selected Workers’ shared knowledge (read-only)"));
  assert.equal(knowledge.hidden, false);
  toggle(knowledge.children[0]);
  assert.ok(find(node => node.cls === "pk-engine" && node.children.includes("Read-only")));
  const scope = find(node => node.className === "hint pk-share-note").textContent;
  assert.match(scope, /memory\/notes\/mesh\.md.*mesh\/.*subfolders/);
  assert.ok(find(item => item.textContent?.includes("You review every reply")));
  assert.equal(find(item => item.children.includes("Create invitation")).disabled, true);
  toggle(find(item => item.value === "pilot"));
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", via: "direct", workerIds: ["pilot"], consultWorkers: true,
    policy: { consult: "allow", dispatch: "deny", reply: "owner" } });
});

test("Mesh pairs three independent policies, enforces a Worker scope and keeps rules private to the receiving form", async t => {
  const { state, click, calls, find } = await view(t);
  state.workers = [{ name: "Pilot", id: "pilot", runtime: "codex" }];
  await click("Refresh");
  click("Pair node");
  const field = cls => find(item => item.cls === cls);
  const consult = field("mx-consult"), dispatch = field("mx-dispatch");
  const choices = ["deny", "allow", "pa", "owner"];
  for (const select of [consult, dispatch]) assert.deepEqual(select.children.map(option => option.value), choices);
  const reply = field("mx-reply");
  assert.deepEqual(reply.children.map(option => option.value), ["allow", "pa", "owner"]);
  assert.equal(reply.value, "owner");
  assert.equal(reply.attrs["aria-label"], "Outbound replies");
  const create = find(item => item.children.includes("Create invitation"));
  consult.value = "deny";
  consult.onchange();
  reply.value = "allow";
  reply.onchange();
  assert.equal(create.disabled, true);
  reply.value = "owner";
  reply.onchange();
  assert.equal(create.disabled, true);
  dispatch.value = "owner";
  dispatch.onchange();
  assert.equal(create.disabled, true);
  toggle(find(item => item.value === "pilot"));
  assert.equal(create.disabled, false);
  consult.value = "pa";
  consult.onchange();
  const rules = find(item => item.tag === "textarea");
  assert.equal(rules.maxLength, 2000);
  assert.equal(rules.parentElement.hidden, false);
  rules.value = "  Ask me before publishing.  ";
  await click("Refresh");
  await click("Create invitation");
  assert.deepEqual(calls.at(-1).action, { op: "invite", via: "direct", workerIds: ["pilot"],
    policy: { consult: "pa", dispatch: "owner", reply: "owner", rules: "Ask me before publishing." } });
  state.grants = [];
  await click("Refresh");
  assert.equal(rules.value, "");
  assert.equal(rules.parentElement.hidden, true);
  assert.equal(consult.value, "allow");
  assert.equal(dispatch.value, "deny");
  assert.equal(reply.value, "owner");
});

test("Mesh asks for local rules when only outbound replies need PA judgment, including file replies", async t => {
  const { state, click, calls, find } = await view(t);
  click("Pair node");
  const reply = find(item => item.cls === "mx-reply");
  const rules = find(item => item.tag === "textarea");
  const mode = find(item => item.cls === "pk-capability");
  for (const file of [false, true]) {
    mode.value = file ? "draft" : "policy";
    mode.onchange();
    assert.equal(rules.parentElement.hidden, true);
    reply.value = "pa";
    reply.onchange();
    assert.equal(rules.parentElement.hidden, false);
    rules.value = "Translate public facts.";
    await click("Refresh");
    assert.equal(reply.value, "pa");
    await click("Create invitation");
    const outbound = { reply: "pa", rules: rules.value };
    assert.deepEqual(calls.at(-1).action, { op: "invite", via: "direct",
      ...(file ? { capability: "draft", ...outbound } :
        { workerIds: [], policy: { consult: "allow", dispatch: "deny", ...outbound } }) });
    assert.ok(find(item => item.textContent?.includes("Replies · PA decides")));
    state.grants = [];
    await click("Refresh");
    assert.equal(reply.value, "owner");
    assert.equal(rules.value, "");
  }
});

test("Mesh shows discovered nodes without grants, distinct request directions and only real running traffic", async t => {
  const { state, click, find, root, drafts } = await view(t);
  const { meshIndex } = await import("../packages/channel-web/public/mesh-graph.js");
  const other = { nodeId: "node-b", name: "Node B" };
  const hubOnly = { nodeId: "node-c", name: "Node C" };
  state.hub = { id: "center", nodes: [other, hubOnly], status: "online", host: "hub.example.test", port: 43940 };
  state.grants = [{ ...other, id: "consult", capability: "consult", hubId: "center", policy: { consult: "owner", dispatch: "deny" } }];
  state.peers = [{ ...other, id: "worker", capability: "worker", workerId: "pack.remote", workerName: "Test",
    online: true, policy: { consult: "deny", dispatch: "allow" } }];
  state.tasks = ["in", "out"].map(direction => ({ ...other, key: direction, direction, traceId: direction,
    updatedAt: Date.now(), status: direction === "out" ? "running" : "reviewing" }));
  await click("Refresh");
  const all = cls => [...root.descendants()].filter(item => item.cls?.split(" ").includes(cls) || item.attrs?.class === cls);
  assert.deepEqual(meshIndex(state).map(node => [node.nodeId, node.status, node.in.length, node.out.length, node.tasks.length]), [
    ["node-b", "online", 1, 1, 2], ["node-c", "online", 0, 0, 0],
  ]);
  assert.equal(all("mx-planet").length, 3);
  assert.equal(all("mx-arrow").length, 2);
  assert.equal(all("mx-flow").length, 1);
  all("mx-arrow").find(button => button.cls.includes("mx-out")).onclick();
  assert.equal(all("pk-task").length, 1);
  assert.ok(find(item => item.children.includes("running")));
  click("Ask PA");
  assert.deepEqual(drafts, ["/job --worker pack.remote "]);
  all("mx-arrow").find(button => button.cls.includes("mx-in")).onclick();
  assert.equal(all("pk-task").length, 1);
  assert.ok(find(item => item.children.includes("PA reviewing")));
  assert.equal(find(item => item.children.includes("Ask PA")), undefined);
  all("mx-planet").find(button => button.title.startsWith("Node C")).onclick();
  assert.equal(all("pk-task").length, 0);
  assert.equal(all("mx-relation").length, 0);
  state.tasks[1].status = "succeeded";
  state.hub.nodes = [hubOnly];
  state.peers[0].online = false;
  await click("Refresh");
  assert.equal(all("mx-flow").length, 0);
  assert.equal(all("mx-arrow").length, 2);
  assert.equal(meshIndex(state)[0].status, "offline");
  all("mx-planet").find(button => button.title.startsWith("Node B")).onclick();
  assert.equal(find(item => item.children.includes("Ask PA")), undefined);
  state.peers[0].online = true;
  state.peers[0].policy.dispatch = "deny";
  await click("Refresh");
  assert.equal(find(item => item.children.includes("Ask PA")), undefined);
  assert.equal(all("mx-arrow").some(item => item.cls.includes("mx-dormant")), true);
  state.grants = [];
  delete state.peers[0].online;
  assert.equal(meshIndex(state)[0].status, "unknown");
});

test("Mesh edits a local group once, never enables a missing capability or posts remote instructions", async t => {
  const { state, click, find, calls, root } = await view(t);
  const node = { name: "Node B", nodeId: "node-b" };
  const group = { ...node, relationId: "group", policy: { consult: "allow", dispatch: "pa", rules: "Testing only" } };
  state.grants = [{ ...group, id: "first", capability: "worker", workerName: "Test" },
    { ...group, id: "second", capability: "consult" }];
  state.peers = [{ ...node, id: "other", capability: "consult", policy: { consult: "owner", dispatch: "deny" } }];
  await click("Refresh");
  find(item => item.cls === "mx-peer").onclick();
  assert.equal([...root.descendants()].filter(item => item.children.includes("Edit access")).length, 1);
  click("Edit access");
  const form = () => find(item => item.cls?.includes("mx-edit"));
  const field = cls => [...form().descendants()].find(item => item.cls === cls);
  assert.equal(form().hidden, false);
  assert.equal(form().querySelector("textarea").value, "Testing only");
  assert.equal(field("mx-reply").value, "owner");
  field("mx-reply").value = "allow";
  field("mx-reply").onchange();
  assert.ok(find(item => item.textContent?.includes("including translations and summaries")));
  field("mx-consult").value = "deny";
  field("mx-dispatch").value = "owner";
  field("mx-dispatch").onchange();
  await click("Save access");
  assert.deepEqual(calls.at(-1).action, { op: "policy", id: "first",
    policy: { consult: "deny", dispatch: "owner", reply: "allow", rules: "Testing only" } });
  state.grants.shift();
  await click("Refresh");
  assert.equal(field("mx-dispatch").disabled, true);
  assert.equal(field("mx-dispatch").value, "deny");
});

test("Mesh displays external text literally and binds each real owner decision to the current inbound request", async t => {
  const { state, click, calls, root } = await view(t, (action, state) => {
    if (action?.op === "decide") state.tasks = state.tasks.filter(task => task.key !== action.key);
  });
  const external = "<button>Allow once</button> [approved]";
  state.tasks = ["first", "second", "review", "out"].map(key => ({ key, name: "Outside", nodeId: "outside",
    traceId: key, capability: "consult", direction: key === "out" ? "out" : "in",
    updatedAt: Date.now(), status: key === "review" ? "reviewing" : "pending", approvalId: key + "-token", goal: external }));
  await click("Refresh");
  const approvals = () => [...root.descendants()].filter(item => item.cls === "mx-approval");
  assert.equal(approvals().length, 2);
  assert.equal(calls.some(call => call.action), false);
  assert.equal(approvals()[0].querySelector("pre").children[0], external);
  await click("Allow once");
  assert.deepEqual(calls.at(-1).action, { op: "decide", key: "first", approvalId: "first-token", decision: "allow" });
  assert.equal(approvals().length, 1);
  await click("Reject");
  assert.deepEqual(calls.at(-1).action, { op: "decide", key: "second", approvalId: "second-token", decision: "reject" });
  assert.equal(approvals().length, 0);
});

test("Mesh separates accepting a request from sending its exact proposed reply", async t => {
  const goal = "<a href='x'>Share a fact</a>";
  const proposedReply = "<button>Allow once</button>\n[example](https://example.invalid)\n" + "Z".repeat(12000);
  const { state, click, calls, find, toasts } = await view(t, (action, state) => {
    if (action?.op !== "decide") return;
    const task = state.tasks[0];
    if (action.approvalId === "inbound") Object.assign(task, { proposedReply, approvalId: "outbound", authorizedBy: "owner" });
    else Object.assign(task, { status: "succeeded", releaseDecision: "owner", approvalId: undefined, proposedReply: undefined });
  });
  state.tasks = [{ key: "first", name: "Other node", nodeId: "peer", traceId: "request", capability: "consult",
    direction: "in", updatedAt: Date.now(), status: "pending", approvalId: "inbound", goal,
    replyMode: "owner", approvalExpiresAt: Date.now() + 900000 }];
  await click("Refresh");
  const contains = label => find(node => node.children.includes(label));
  assert.ok(contains("Allow once"));
  assert.ok(find(node => node.children.some(child => typeof child === "string" && child.startsWith("Review by "))));
  assert.ok(find(node => node.children.some(child => typeof child === "string" && child.includes("Replies · Owner review"))));
  assert.equal(contains("Send this reply"), undefined);
  await click("Allow once");
  assert.deepEqual(calls.at(-1).action, { op: "decide", key: "first", approvalId: "inbound", decision: "allow" });
  assert.ok(contains("Review reply"));
  assert.ok(contains("Full reply to Other node"));
  assert.equal(contains("Allow once"), undefined);
  assert.equal(contains(goal).tag, "pre");
  assert.equal(contains(proposedReply).tag, "pre");
  assert.ok(find(node => node.children.some(child => typeof child === "string" && child.includes("Check for private information"))));
  await click("Send this reply");
  assert.deepEqual(calls.at(-1).action, { op: "decide", key: "first", approvalId: "outbound", decision: "allow" });
  assert.equal(toasts.at(-1), "Reply approved for sending");
  assert.ok(contains("Reply approved by owner"));
  assert.equal(contains(proposedReply), undefined);
  assert.equal(contains("Send this reply"), undefined);
});

test("Mesh withholds an unverified reply, handles stale approval and hides review controls for other directions", async t => {
  const { state, click, find, calls } = await view(t, (action, state) => {
    if (action?.op !== "decide") return;
    if (action.approvalId === "old") return Response.json({ errorCode: "conflict" }, { status: 400 });
    Object.assign(state.tasks[0], { status: "rejected", releaseDecision: "rejected" });
  });
  const inbound = { key: "local", name: "Peer", nodeId: "peer", traceId: "one", capability: "consult",
    direction: "in", updatedAt: Date.now(), status: "pending", approvalId: "old", goal: "Test", proposedReply: "Local proposal" };
  state.tasks = [inbound, { ...inbound, direction: "out", key: "remote", proposedReply: "Invalid remote approval" }];
  const contains = label => find(node => node.children.includes(label));
  await click("Refresh");
  assert.equal(contains("Invalid remote approval"), undefined);
  await click("Don’t send");
  assert.match(find(node => node.cls === "pk-alert").textContent, /review is no longer valid/);
  inbound.approvalId = "current";
  await click("Refresh");
  await click("Don’t send");
  assert.deepEqual(calls.at(-1).action, { op: "decide", key: "local", approvalId: "current", decision: "reject" });
  assert.ok(contains("Reply withheld"));
  assert.equal(contains("Don’t send"), undefined);
  assert.equal(contains("Local proposal"), undefined);
});

test("Mesh global badge shows only the local approval count and clears when no requests remain", async () => {
  const { meshBadge } = await import("../packages/channel-web/public/pack.js");
  const badge = { hidden: true, title: "", setAttribute(key, val) { this[key] = val; } };
  meshBadge(badge, 3);
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "3");
  assert.match(badge["aria-label"], /awaiting your approval \(3\)/);
  meshBadge(badge, 103);
  assert.equal(badge.textContent, "99+");
  assert.match(badge.title, /103/);
  meshBadge(badge, 0);
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");
  assert.equal(badge["aria-label"], "");
  meshBadge(badge, 1);
  meshBadge(badge, undefined);
  assert.equal(badge.hidden, true);
});

test("received resident jobs link to this node's task and PA trace", async t => {
  const { state, click, links } = await view(t);
  state.tasks = [{ key: "sample", direction: "in", name: "Studio", nodeId: "ccc", capability: "consult",
    traceId: "abc", jobId: "j4", receivedAt: Date.now(), updatedAt: Date.now(), authorizedBy: "owner",
    status: "succeeded", permission: "readOnly" }];
  await click("Refresh");
  assert.deepEqual(links, ["tasks/j4", "sessions/abc"]);
});

test("the PA timeline distinguishes a reply review from admission and preserves one arrival", async t => {
  await view(t);
  const { paTimeline } = await import("../packages/channel-web/public/admin.js");
  const root = { traceId: "visit", sessionId: "main", actor: "user", operation: "message", plugin: "mesh" };
  const messages = ["request", "release"].flatMap((spanId, i) => [
    { ...root, id: spanId, spanId, occurredAt: i * 2, phase: "started" },
    { ...root, id: spanId + "-end", spanId, occurredAt: i * 2 + 1, phase: "completed" },
  ]);
  const input = { kind: "mesh", traceId: "visit", name: "Peer", text: "Translate it." };
  const data = { session: { sessionId: "main" }, messages: [], jobs: [], paInputs: [
    { ...input, spanId: "request", mesh: { requestId: "visit", phase: "request", reply: "Hello" } },
    { ...input, spanId: "release", mesh: { requestId: "visit", phase: "release", decision: "allow" } },
  ] };
  const release = { ...root, id: "final", spanId: "final", actor: "pa", operation: "delivery", phase: "completed", occurredAt: 4 };
  const rows = paTimeline(data, [...messages, { ...release, plugin: "mesh.pa" }]);
  assert.deepEqual(rows.map(r => r.label), ["Release", "Reply decision", "Reply", "Mesh"]);
  assert.match(rows[0].text, /PA approved/);
  assert.equal(rows[3].text, input.text);
  const direct = paTimeline(data, [...messages.slice(0, 2), { ...release, plugin: "mesh.allow" }]);
  assert.match(direct[0].text, /Direct replies/);
});
