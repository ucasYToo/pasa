import assert from "node:assert/strict";
import test from "node:test";
import {
  clubTarget, dayNotes, normalizedJobId, pageSize, panePath, sessionDraft, sessionPage, workerMatches, meshPreview,
  clubCommand, clubDirectory, clubSubmission, clubMembers, clubPath, clubPlan, clubRequest, clubRoute, displayId, isUnread, latestAt, readKey,
} from "../packages/channel-web/public/club-model.js";

const editor = Object.freeze({ id: "editor-1", name: "编辑", runtime: "inherit" });
const reader = Object.freeze({ id: "reader", name: "资料员", runtime: "codex", webSearch: true });
const settings = { workers: [editor, reader] };
const job = (n, extra = {}) => ({
  id: "j" + n, traceId: "t" + n, workerId: editor.id, status: "succeeded", canContinue: true,
  goal: "目标 " + n, createdAt: n * 100, updatedAt: n * 100 + 10, deliveredAt: null, ...extra,
});
const ask = (n, text) => ({ id: "m" + n, traceId: "t" + n, at: n * 100 - 2, role: "user", channel: "web", text });
const reply = (m, text, extra = {}) => ({
  id: "out-" + m.id, traceId: m.traceId, at: m.at + 1, role: "pa", channel: "web", replyTo: m.id, text, status: "sent", ...extra,
});
const project = (jobs, messages = [], seen = new Set()) => clubMembers(settings, { jobs, messages }, seen);

test("Club finds exact job numbers in continuations without matching other IDs or text", () => {
  for (const id of ["#12", " j12 ", "J12"]) assert.equal(normalizedJobId(id), "j12");
  for (const q of ["", "12", "#", "j-1", "j1 a", "memo #1"]) assert.equal(normalizedJobId(q), undefined);
  const [member] = project([job(1, { cwd: "/work/Alpha" }), job(12, { continueFrom: "j1" }),
    job(120, { goal: "see #12" })]);
  const find = q => workerMatches(member, "Claude Code", q)?.map(t => t.key);
  for (const q of ["#1", " J12 ", "目标 12", "/alpha"]) assert.deepEqual(find(q), ["j1"]);
  assert.deepEqual(find("see #12"), ["j120"]);
  assert.deepEqual(find("claude"), ["j120", "j1"]);
  assert.equal(find("#2"), undefined);
});

test("Active and unread filter whole sessions independently, including pending PA decisions", () => {
  const first = job(1);
  const request = ask(5, clubCommand(editor, undefined, "", "查找说明"));
  const jobs = [first, job(2, { continueFrom: "j1", status: "running" }), job(3, { status: "queued" }),
    job(4, { status: "failed" })];
  const [member, idle] = project(jobs, [request]);
  const find = (filter, q = "") => workerMatches(member, "Codex", q, filter)?.map(t => t.key);
  assert.deepEqual(find("active"), ["ask-m5", "j3", "j1"]);
  assert.deepEqual(find("unread"), ["j4", "j1"]);
  assert.equal(find("active", "#4"), undefined);
  assert.deepEqual(find("unread", "#4"), ["j4"]);
  assert.deepEqual(workerMatches(idle, "Codex", ""), []);
  assert.equal(workerMatches(idle, "Codex", "", "active"), undefined);
  const [read] = project(jobs, [request], new Set([readKey(first)]));
  assert.deepEqual(workerMatches(read, "Codex", "", "unread").map(t => t.key), ["j4"]);
});

test("Club groups only explicit continuations by member and preserves retired members and job order", () => {
  const a = job(1, { sessionId: "same" });
  const b = job(2, { sessionId: "same", retryOf: "j1", traceId: a.traceId, status: "queued" });
  const c = job(3, { continueFrom: "j1", status: "running" });
  const d = job(4, { continueFrom: "j3", workerId: "retired" });
  const jobs = Object.freeze([d, c, job(5, { workerId: undefined }), a, b]);
  const [retired, active, idle] = project(jobs);
  assert.equal(retired.retired, true);
  assert.equal(retired.worker.id, "retired");
  assert.equal(retired.sessions[0].key, "j4");
  assert.equal(active.worker, editor);
  assert.equal(active.index, 0);
  assert.equal(active.running, 1);
  assert.equal(active.queued, 1);
  assert.deepEqual(active.sessions.map(s => s.jobs.map(j => j.id)), [["j1", "j3"], ["j2"]]);
  assert.equal(active.sessions[0].busy, true);
  assert.equal(active.sessions[0].latest, c);
  assert.equal(idle.worker, reader);
  assert.deepEqual(idle.sessions, []);
});

test("a single PA dispatch can own multiple independent jobs without attaching sibling replies", () => {
  const request = ask(1, clubCommand(editor, null, "", "检查标题并核对资料"));
  const dispatch = reply(request, "我来安排。", { kind: "dispatch", jobIds: ["j1", "j2"] });
  const extra = reply(request, "另一项工作", { kind: "dispatch", jobIds: ["j3"] });
  const wrong = reply(ask(9, "其他请求"), "无关", { kind: "dispatch", jobIds: ["j1"] });
  const data = [job(1), job(2, { traceId: "t1", workerId: reader.id }), job(3, { traceId: "t1" })];
  const turns = project(data, [request, dispatch, extra, wrong]).flatMap(m => m.sessions.flatMap(s => s.turns));
  assert.equal(turns.length, 3);
  for (const turn of turns) {
    assert.equal(turn.request, request);
    assert.equal(turn.reply, turn.job.id === "j3" ? extra : dispatch);
  }
});

test("unread state belongs to the exact terminal job, not the entire thread or an unstable update time", () => {
  const a = job(1);
  const seen = new Set([readKey(a)]);
  for (const status of ["running", "queued", "interrupted"]) assert.equal(isUnread(job(2, { status }), seen), false);
  for (const status of ["succeeded", "failed", "cancelled"]) assert.equal(isUnread(job(2, { status }), seen), true);
  assert.equal(isUnread({ ...a, updatedAt: 148, deliveredAt: 160 }, seen), false);
  assert.equal(isUnread({ ...a, traceId: "other" }, seen), true);
  assert.equal(isUnread({ ...a, createdAt: 850 }, seen), true);
  const b = job(2, { continueFrom: a.id, report: { text: "已核实" }, output: "执行原文", deliveredAt: 420 });
  const [member] = project([b, a, job(3)], [], seen);
  assert.equal(member.unread, 2);
  assert.equal(member.sessions[0].unread, 1);
  assert.equal(member.sessions[0].at, latestAt(b));
  assert.equal(member.sessions[0].preview, "已核实");
  assert.equal(latestAt({ createdAt: 1 }), 1);
  assert.equal(latestAt(a), a.updatedAt);
  assert.equal(seen.size, 1);
});

test("Club commands preserve text and literal options while keeping temporary runtime choices local", () => {
  const prior = job(1);
  const continuation = clubCommand(editor, prior, "", "  补充一段\n保留换行  ");
  assert.equal(continuation, "/job --worker editor-1 --continue j1 补充一段\n保留换行");
  assert.deepEqual(clubRequest(continuation), {
    member: editor.id, parent: "j1", override: undefined, text: "补充一段\n保留换行",
  });
  const literal = "--runtime codex --continue j3 当作普通文本";
  const fresh = clubCommand(editor, prior, "deepseek", literal);
  assert.equal(fresh, "/job --worker editor-1 --runtime deepseek --new -- " + literal);
  assert.deepEqual(clubRequest(fresh), { member: editor.id, override: "deepseek", parent: undefined, text: literal });
  assert.equal(editor.runtime, "inherit");
  assert.equal(clubCommand(editor, prior, "", "继续"), "/job --worker editor-1 --continue j1 继续");
  for (const previous of [undefined, job(1, { canContinue: false }), job(1, { status: "running" }), job(1, { workerId: reader.id })]) {
    assert.equal(clubCommand(editor, previous, "", "核对"), "/job --worker editor-1 --new 核对");
  }
  assert.throws(() => clubCommand(reader, prior, "deepseek", "检索"), /Codex/);
  for (const text of ["/job 写作", "/job --worker reader 不带会话选项", "引用 " + fresh]) assert.equal(clubRequest(text), undefined);
  assert.equal(displayId("j134"), "#134");
  assert.equal(displayId("job-a"), "job-a");
});

test("the composer distinguishes public search follow-up, native continuation and every fresh start", () => {
  const prior = job(1, { workerId: reader.id, canContinue: false, canFollowUp: true });
  const plan = clubPlan(reader, prior, "");
  assert.equal(plan.label, "追问 #1");
  assert.match(plan.note, /独立临时会话.*问题和结果/);
  assert.equal(clubCommand(reader, prior, "", "明天呢"), "/job --worker reader --continue j1 明天呢");
  assert.equal(clubPlan(editor, job(1), "").label, "PA 续接 #1");
  for (const [state, why] of [
    [{ status: "queued" }, /排队/], [{ status: "running" }, /执行/],
    [{ status: "interrupted" }, /中断/], [{ status: "failed" }, /失败/],
    [{ status: "cancelled" }, /取消/], [{}, /恢复/], [{ sessionId: "x" }, /工作目录/],
  ]) {
    const previous = job(2, { canContinue: false, ...state });
    const mode = clubPlan(editor, previous, "");
    assert.match(mode.note, why);
    assert.match(clubCommand(editor, previous, "", "继续"), / --new /);
  }
  assert.match(clubPlan(reader, { ...prior, canFollowUp: false }, "").note, /没有可核对的联网记录/);
});

const workspaces = { activeWorkers: { [editor.id]: "/active/editor" }, workers: "/pending/workers", separator: "/" };
test("Club keeps directory overrides local to one draft and never puts them in PA command text", () => {
  const drafts = new Map();
  const draft = sessionDraft(drafts, editor.id);
  const directory = () => clubDirectory(editor, undefined, draft, "codex", workspaces);
  assert.equal(directory().path, "/active/editor");
  assert.equal(directory().workerCwd, undefined);
  draft.workerCwd = "/demo/project one #2";
  assert.equal(sessionDraft(drafts, "other").workerCwd, undefined);
  assert.equal(sessionDraft(drafts, editor.id, { key: "j3", turns: [] }).workerCwd, undefined);
  assert.equal(sessionDraft(drafts, editor.id).workerCwd, draft.workerCwd);
  assert.equal(directory().path, draft.workerCwd);
  const command = clubCommand(editor, undefined, "", "整理文件");
  const first = clubSubmission(command, directory().workerCwd);
  assert.equal(first.text, "/job --worker editor-1 --new 整理文件");
  assert.equal(first.workerCwd, draft.workerCwd);
  assert.equal(clubSubmission(command, directory().workerCwd, first).id, first.id);
  assert.notEqual(clubSubmission(command, "/demo/other", first).id, first.id);
  assert.notEqual(clubSubmission(command + "。", draft.workerCwd, first).id, first.id);
  delete draft.workerCwd;
  const reset = clubSubmission(command, directory().workerCwd, first);
  assert.notEqual(reset.id, first.id);
  assert.equal("workerCwd" in reset, false);
  assert.equal(directory().path, "/active/editor");
});

test("continuation shows only the recorded directory, except a temporary runtime starts a fresh task", () => {
  const draft = { workerCwd: "/temporary" };
  const previous = job(1, { cwd: "/previous" });
  const resolve = () => clubDirectory(editor, previous, draft, "codex", workspaces);
  assert.deepEqual(resolve(), { locked: true, path: "/previous" });
  const legacy = clubDirectory(editor, job(1), draft, "codex", workspaces);
  assert.deepEqual(legacy, { locked: true, path: undefined });
  draft.runtime = "claude";
  assert.deepEqual(resolve(), { locked: false, path: "/temporary", workerCwd: "/temporary" });
  draft.runtime = "";
  assert.equal(resolve().workerCwd, undefined);
  assert.equal(clubDirectory(reader, undefined, draft, "codex", workspaces), undefined);
  assert.equal(clubDirectory(editor, undefined, draft, "fake-echo", workspaces), undefined);
  draft.runtime = "fake-stream";
  assert.equal(resolve(), undefined);
  draft.runtime = "deepseek";
  assert.equal(clubDirectory(editor, undefined, draft, "fake-echo", workspaces).path, "/temporary");
});

test("a clarification or declined request remains visible without inventing a Worker task", () => {
  const pending = ask(1, clubCommand(editor, undefined, "", "看看标题"));
  const failed = ask(2, clubCommand(editor, undefined, "", "核对出处"));
  const refusal = reply(failed, "需要补充来源。", { status: "failed" });
  const copy = { ...pending, id: "outside", channel: "telegram" };
  const [member] = project([], [pending, reply(pending, "", { status: "pending" }), failed, refusal,
    { ...refusal, channel: "telegram", text: "无关消息" }, copy, ask(5, "普通聊天")]);
  assert.equal(member.unread, 0);
  assert.equal(member.sessions.length, 2);
  const [declined, waiting] = member.sessions;
  assert.equal(declined.preview, refusal.text);
  assert.equal(declined.waiting, false);
  assert.equal(declined.latest, undefined);
  assert.deepEqual(declined.jobs, []);
  assert.equal(waiting.waiting, true);
  assert.equal(waiting.key, "ask-" + pending.id);
  assert.equal(waiting.title, "看看标题");
});

test("a clarification precedes a later continuation in the same conversation", () => {
  const a = job(1);
  const prompt = ask(2, clubCommand(editor, a, "", "继续检查"));
  const answer = reply(prompt, "检查哪一段？");
  const next = ask(3, clubCommand(editor, a, "", "最后一段"));
  const b = job(2, { traceId: next.traceId, continueFrom: a.id, createdAt: 300, updatedAt: 330, output: "已核对最后一段" });
  const [member] = project([a,b], [prompt, answer, next]);
  const [thread] = member.sessions;
  assert.equal(member.sessions.length, 1);
  assert.deepEqual(thread.turns.map(t => t.job?.id || t.request.id), ["j1", "m2", "j2"]);
  assert.equal(thread.preview, b.output);
  assert.equal(thread.latest, b);
  assert.equal(thread.waiting, false);
});

test("Club route round-trips a member, a nested session key and its trace tab exactly once", () => {
  const id = "编辑 / A";
  const key = "ask-local:a/b%2F#1";
  assert.equal(clubPath("editor"), "club/editor");
  assert.equal(clubPath("editor", "j4", "chat"), "club/editor/j4");
  assert.deepEqual(clubRoute("club/editor/j4"), { id: "editor", key: "j4", tab: undefined });
  assert.deepEqual(clubRoute(clubPath(id, undefined, "trace")), { id, key: "", tab: "trace" });
  assert.deepEqual(clubRoute("#" + clubPath(id, key, "trace")), { id, key, tab: "trace" });
  assert.deepEqual(clubRoute("#club"), { id: "", key: "", tab: undefined });
  assert.deepEqual(clubRoute("#club/%ZZ/trace"), {});
  assert.deepEqual(clubRoute("#tasks/worker/editor"), {});
});

test("Club pins do not shadow Worker IDs and existing links open the right member", () => {
  assert.equal(clubTarget("#workers").role, "pa");
  assert.equal(clubTarget("#notes").role, "shadow");
  assert.deepEqual(clubTarget("#sessions/id%2F2"), { role: "pa", tab: "trace", focus: "id/2" });
  assert.equal(clubTarget("#traces").role, "search");
  assert.equal(clubTarget("#pa/debug").tab, "trace");
  assert.equal(clubTarget("#shadow-agent/debug").tab, "trace");
  assert.equal(clubTarget("#club/editor/j1/debug").tab, "trace");
  assert.equal(clubTarget("#club/%ZZ").role, "pa");
  assert.equal(clubTarget("#prompts/worker/pa").id, "pa");
  for (const id of ["pa", "shadow", "shadow-agent", "settings"]) {
    for (const tab of ["chat", "memory", "versions", "settings", "today"]) {
      assert.deepEqual(clubTarget(panePath("worker", tab, id, "j8")), { role: "worker", id, key: "j8", tab });
    }
  }
});

test("Session directory grows five rows at a time, keeping a deep-linked selection in view", () => {
  const threads = Array.from({ length: 12 }, (_, i) => ({ key: "j" + i }));
  assert.equal(pageSize, 5);
  assert.deepEqual(sessionPage(threads), threads.slice(0, 5));
  assert.equal(sessionPage(threads, pageSize * 2).length, 10);
  assert.deepEqual(sessionPage(threads, pageSize * 3), threads);
  assert.deepEqual(sessionPage(threads, pageSize, threads[11]), [...threads.slice(0, 4), threads[11]]);
  assert.deepEqual(sessionPage(threads.slice(6), pageSize, threads[0]), threads.slice(6, 11));
});

test("Day notes contain only this member's final replies since the service day boundary", () => {
  const jobs = [job(1, { output: "yesterday" }), job(2, { output: "at cutoff" }),
    job(3, { output: "failed", status: "failed" }), job(4, { output: "   " }),
    job(5, { output: "private", workerId: reader.id }), job(6, { output: "last", continueFrom: "j2" })];
  assert.deepEqual(dayNotes({ jobs, workerDayStart: 210 }, editor.id).map(j => j.output), ["last", "at cutoff"]);
});

test("Draft typed while PA considers a request follows the committed session once", () => {
  const drafts = new Map();
  const m = ask(1, clubCommand(editor, null, "", "练习"));
  const pending = project([], [m]).find(x => x.worker.id === editor.id).sessions[0];
  const draft = sessionDraft(drafts, editor.id, pending);
  Object.assign(draft, { text: "下一条", runtime: "codex" });
  const committed = project([job(1), job(2, { traceId: m.traceId })], [m])[0].sessions;
  assert.equal(sessionDraft(drafts, editor.id, committed.find(t => t.key === "j1")), draft);
  assert.notEqual(sessionDraft(drafts, editor.id, committed.find(t => t.key === "j2")), draft);
  assert.notEqual(sessionDraft(drafts, reader.id, pending), draft);
  assert.equal(drafts.has(editor.id + "/ask-" + m.id), false);
});

test("Shared Workers appear on pairing, route through PA and leave history after disconnect", () => {
  const id = "pack." + "6".repeat(32);
  const data = { jobs: [], messages: [], packWorkers: [id], packNames: { [id]: "Workshop · Reviewer" } };
  const [entry] = clubMembers({ workers: [] }, data, new Set());
  assert.equal(entry.worker.name, "Mesh · Workshop · Reviewer");
  assert.equal(entry.retired, false);
  assert.equal(entry.sessions.length, 0);
  const target = entry.worker;
  assert.equal(clubCommand(target, undefined, "", "Check this"), "/job --worker " + id + " --new Check this");
  assert.equal(clubDirectory(target, undefined, {}, "codex", {}), undefined);
  assert.throws(() => clubCommand(target, undefined, "codex", "Override"));
  assert.equal(clubTarget(clubPath(id, "new", "settings")).tab, "chat");
  const completed = job(1, { workerId: id });
  assert.equal(clubPlan(target, completed).parent, undefined);
  const [retired] = clubMembers({ workers: [] }, { ...data, jobs: [completed], packWorkers: [] }, new Set());
  assert.equal(retired.retired, true);
  assert.equal(retired.sessions[0].latest, completed);
});

const remote = (id, capability, patch = {}) => ({
  workerId: "pack." + id.repeat(32), nodeId: "garden", name: "Garden", capability,
  workerName: capability === "worker" ? "Editor" : undefined,
  available: true, status: "online", expiresAt: 0,
  policy: { consult: "allow", dispatch: "pa", reply: "owner", rules: "PRIVATE" },
  ...patch,
});
test("PA's sidebar preview shows only the latest inbound node and event type, preserving later chats", () => {
  const earlier = { name: "Maple", receivedAt: 15, updatedAt: 88, capability: "draft" };
  const latest = { name: "Garden", receivedAt: 21, capability: "consult", goal: "PRIVATE", proposedReply: "PRIVATE" };
  const inbox = [latest, earlier];
  assert.equal(meshPreview(), undefined);
  assert.deepEqual(meshPreview(inbox), { preview: "Garden · 外部咨询", at: 21 });
  assert.deepEqual(meshPreview([earlier], 10), { preview: "Maple · 外部文稿请求", at: 15 });
  assert.deepEqual(meshPreview([{...latest, capability:"worker"}], 20), { preview: "Garden · 外部任务", at: 21 });
  assert.equal(meshPreview(inbox, 21), undefined);
  assert.equal(meshPreview(inbox, 22), undefined);
});
test("Club puts Mesh after local Workers, differentiates each direction and sends literal requests through PA", () => {
  const peers = [remote("a", "consult"), remote("b", "worker", {workspaceWrite:true}), remote("c", "draft")];
  const jobs = peers.map(({workerId}, i) => job(i + 1, {workerId}));
  const entries = clubMembers(settings, { jobs, meshPeers: peers, messages: [], packWorkers: ["pack." + "0".repeat(32)] }, new Set());
  assert.deepEqual(entries.map(m => m.worker.id), [editor.id, reader.id, ...peers.map(p => p.workerId).reverse()]);
  assert.doesNotMatch(JSON.stringify(entries), /PRIVATE/);
  for (const {worker, sessions, retired} of entries.slice(2)) {
    const member = worker.id, prior = sessions[0].latest;
    assert.equal(retired, false);
    assert.equal(prior.workerId, member);
    const dispatch = worker.mesh.capability === "worker";
    assert.equal(worker.mesh.access, dispatch ? "pa" : "allow");
    assert.equal(worker.mesh.reply, "owner");
    assert.equal(worker.mesh.write, dispatch);
    assert.ok(worker.name.includes("Garden"));
    assert.equal(clubDirectory(worker, prior, {workerCwd: "path"}, "codex", {}), undefined);
    assert.throws(() => clubCommand(worker, prior, "codex", "Override"));
    for (const text of ["Plain text", "--runtime codex --continue j3 literal", "--new -- goal\nmore", "--"]) {
      const command = clubCommand(worker, prior, "", text);
      assert.equal(command, "/job --worker " + member + " " + (text.startsWith("--") ? "-- " : "") + text);
      assert.deepEqual(clubRequest(command), {member, text});
    }
  }
});

test("Club uses exact local job/trace receipts and keeps revoked, denied, unknown and offline connections view-only", () => {
  const peer = remote("a", "consult");
  const workerId = peer.workerId;
  const task = job(1, {workerId, status:"running"});
  const request = ask(1, "/job --worker " + workerId + " Check public facts.");
  const make = (meshPeers, status) => clubMembers({ workers: [] }, {
    meshPeers, jobs: [task], messages: [request], meshOutgoing: [
      {jobId: task.id, traceId: "other", status: "reviewing", name:"PRIVATE"},
      {jobId: task.id, traceId: task.traceId, status, name: peer.name},
    ],
  }, new Set());
  for (const [status, label] of [["pending", /主人审批/], ["reviewing", /PA 判断/], ["rejected", /已拒绝/]]) {
    const [entry] = make([peer], status);
    const thread = entry.sessions[0];
    assert.equal(entry.sessions.length, 1);
    assert.equal(thread.turns[0].request, request);
    assert.match(thread.turns[0].remoteStatus, label);
    assert.match(thread.preview, label);
  }
  const disabled = [
    { status: "offline" }, { status: "unknown" }, { status: "disabled" }, { available: false },
    { expiresAt: 1 }, { policy: {consult:"deny",dispatch:"allow",reply:"allow"} },
  ];
  for (const patch of disabled) {
    const [entry] = make([{...peer, ...patch}], "pending");
    assert.equal(entry.retired, true);
    assert.equal(entry.sessions[0].latest, task);
    assert.throws(() => clubCommand(entry.worker, task, "", "Override"));
  }
  const [entry] = make([], "revoked");
  assert.equal(entry.retired, true);
  assert.equal(entry.worker.name, peer.name);
  assert.equal(entry.sessions[0].latest, task);
  assert.doesNotMatch(JSON.stringify(entry), /PRIVATE/);
  const [pending] = clubMembers({workers:[]}, {meshPeers: [], jobs: [], messages: [request]}, new Set());
  assert.equal(pending.retired, true);
  assert.equal(pending.sessions[0].title, "Check public facts.");
});
