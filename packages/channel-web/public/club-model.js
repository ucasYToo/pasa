import { t as tr } from "./i18n.js";
import { defaultDirectory } from "./directory-picker.js";
import { requestId } from "./browser-id.js";

// Club projects the existing PA inbox and durable job store. No second chat log.
const finished = new Set(["succeeded", "failed", "cancelled"]);
export const readKey = job => job.traceId + "/" + job.id + "/" + job.createdAt;
export const isUnread = (job, seen) => finished.has(job.status) && !seen.has(readKey(job));
export const latestAt = job => job.deliveredAt || job.updatedAt || job.createdAt;
export const displayId = id => id.replace(/^j(?=\d+$)/, "#");
export const isPack = id => /^pack\.[a-f0-9]{32}$/.test(id);
// Peers never enter the editable local Worker roster.
export const workerRef = (id, data) => isPack(id)
  ? "Mesh · " + (data?.meshNames?.[id] || data?.packNames?.[id] || id.slice(5, 13)) : id;
export function normalizedJobId(query) {
  const match = /^[j#](\d+)$/i.exec(query.trim());
  return match ? "j" + match[1] : undefined;
}

export function clubRequest(line) {
  const m = /^\/job --worker ([\w.-]+)(?: --runtime ([\w.-]+))? (?:--new|--continue (j\d+)) (?:-- )?([\s\S]+)$/.exec(line);
  if (m) return { member: m[1], override: m[2], parent: m[3], text: m[4] };
  const remote = /^\/job --worker (pack\.[a-f0-9]{32}) (?:-- |(?!--))([\s\S]+)$/.exec(line);
  if (remote) return { member: remote[1], text: remote[2] };
}

// The PA directory uses the arrival time, never a later approval or delivery.
// Do not copy the goal or any unreleased reply into an inbox preview.
export function meshPreview(inbox, chatAt = 0) {
  let latest;
  for (const entry of inbox || []) {
    if (entry.receivedAt > (latest?.receivedAt ?? chatAt)) latest = entry;
  }
  if (!latest) return;
  const kind = latest.capability === "worker" ? tr("外部任务", "External task")
    : latest.capability === "draft" ? tr("外部文稿请求", "External draft request") : tr("外部咨询", "External consultation");
  return { preview: (latest.name || "Mesh") + " · " + kind, at: latest.receivedAt };
}

const receipts = {
  pending: tr("等待对方主人审批", "Awaiting the peer owner’s approval"),
  reviewing: tr("对端 PA 判断中", "Peer PA reviewing"),
  rejected: tr("对方已拒绝", "Declined by peer"),
  revoked: tr("授权已撤销", "Access revoked"),
  expired: tr("已过期", "Expired"),
  running: tr("对端处理中", "Processing on peer"),
  interrupted: tr("连接中断", "Connection interrupted"),
  busy: tr("对方繁忙，请稍后恢复原任务", "Peer busy. Resume this task later."),
  cancelling: tr("取消中", "Cancelling"),
  cancelled: tr("已取消", "Cancelled"),
  failed: tr("未收到对方答复", "No reply received"),
};

// Project only sender-visible access. Neither another node's settings nor its
// runtime session belong in Club. A replacement invitation has a fresh ID.
function remoteMember(peer) {
  const { workerId: id, nodeId, name, capability, workerName, policy, status, expiresAt } = peer;
  const dispatch = capability === "worker";
  const title = dispatch ? workerName || "Worker" : capability === "draft" ? tr("文本文件", "Text file") : "PA";
  const access = policy?.[dispatch ? "dispatch" : "consult"];
  const expired = expiresAt > 0 && expiresAt <= Date.now();
  const available = peer.available === true && status === "online" && !expired && ["allow","pa","owner"].includes(access);
  return {
    id, name: name + " · " + title, runtime: "pack",
    avatar: dispatch ? undefined : capability === "draft" ? "researcher_rollie" : "orbit",
    mesh: { nodeId, name, title, capability, status, access, available, expired,
      write: dispatch && !!peer.workspaceWrite, reply: policy?.reply ?? "owner" },
  };
}

// Use the same plan for the visible mode and the request sent to PA.
export function clubPlan(worker, previous, override) {
  if (worker.runtime === "pack") {
    if (override) throw new Error(tr("运行时由对方配置。", "The remote node controls the runtime."));
    const capability = worker.mesh?.capability;
    const label = capability === "consult" ? tr("经 PA 咨询", "Ask via PA") :
      capability === "draft" ? tr("经 PA 请求文件", "Request file via PA") : tr("经 PA 委托", "Delegate via PA");
    return { label, note: previous
      ? tr("这是一条新请求。只填写本次需要分享的背景，不会续接对端会话。", "This is a new request. Include only the context you want to share. It won’t resume a remote session.")
      : tr("本机 PA 会把你的请求交给对端 PA。请只填写可分享的内容。", "Your PA will send the request to the other PA. Include only what you want to share.") };
  }
  if (override) {
    if (worker.webSearch) throw new Error(tr("联网成员仅支持独立的 Codex 查询。", "Web search requires an isolated Codex session."));
    return { label: tr("临时切换 · 新会话", "New session · Override"), note: previous && tr("本次将新开会话，不带上轮对话。选回第一项可取消临时切换。", "This starts a new session without the previous conversation. Select the first option to keep the current runtime.") };
  }
  if (!previous) return { label: tr("先交给 PA", "Via PA") };
  const id = displayId(previous.id);
  if (previous.status === "succeeded" && previous.workerId === worker.id) {
    if (worker.webSearch && previous.canFollowUp) return {
      label: tr("追问 ", "Follow up on ") + id, parent: previous.id,
      note: tr("联网查询使用独立临时会话。这次会带上 ", "This search will use an isolated session and carry over the question and result from ") + id + tr(" 的问题和结果，点「新会话」可单独查询。", ". Choose New session for a separate search."),
    };
    if (previous.canContinue) return { label: tr("PA 续接 ", "Continue ") + id, parent: previous.id };
  }
  const reason = {
    queued: tr("还在排队，请等任务完成后再追问。", " is queued. Wait for it to finish before following up."),
    running: tr("正在执行，请等任务完成后再追问。", " is running. Wait for it to finish before following up."),
    interrupted: tr("已中断，可到任务详情恢复原任务。", " was interrupted. Open the task to resume it."),
    failed: tr("执行失败，没有成功结果可续接。", " failed. No successful result to continue."),
    cancelled: tr("已取消，未保留可续接的结果。", " was cancelled. No result to continue."),
  }[previous.status] || (worker.webSearch ? tr("没有可核对的联网记录，请写明要查询的内容。", " has no search history. Include the details of your query.") :
    previous.sessionId ? tr("与当前成员的运行时或工作目录不匹配，请检查成员设置。", " no longer matches this Worker’s runtime or directory. Check Worker settings.") :
    tr("没有留下可恢复的会话，请在新消息中补充必要背景。", " has no session to resume. Include any necessary background."));
  return { label: tr("另开会话", "New session"), note: id + " " + reason + tr(" 现在发送会新开会话。", " Sending now starts a new session.") };
}

export function clubCommand(worker, previous, override, text) {
  const { parent } = clubPlan(worker, previous, override);
  if (worker.mesh && !worker.mesh.available) throw new Error(tr("对端暂不可用。", "Peer unavailable."));
  return "/job --worker " + worker.id + (override ? " --runtime " + override : "")
    + (worker.mesh ? "" : parent ? " --continue " + parent : " --new") + (text.trim().startsWith("--") ? " -- " : " ") + text.trim();
}

// A continuation is bound to the original session's directory. A new session
// sends only an explicit pick, never the displayed default or a previous path.
export function clubDirectory(worker, previous, draft, mainRuntime, workspaces) {
  if (worker.webSearch || worker.runtime === "pack") return;
  const { parent } = clubPlan(worker, previous, draft.runtime);
  const runtime = draft.runtime || (parent && previous.runtimeOverride) || worker.runtime;
  const effective = runtime === "inherit" ? mainRuntime : runtime;
  if (!effective || effective.startsWith("fake-")) return;
  if (parent) return { locked: true, path: previous.cwd };
  if (!workspaces) return;
  const fallback = workspaces.activeWorkers?.[worker.id] || worker.cwd || defaultDirectory(workspaces, worker.id);
  return { locked: false, path: draft.workerCwd || fallback, workerCwd: draft.workerCwd };
}

export function clubSubmission(text, workerCwd, retry) {
  if (retry?.text === text && retry.workerCwd === workerCwd) return retry;
  return { text, id: requestId(), ...(workerCwd && { workerCwd }) };
}

const tabs = new Set(["trace", "memory", "today", "versions", "settings", "debug"]);
export const clubPath = (id, key, tab) => "club/" + encodeURIComponent(id) + (key ? "/" + encodeURIComponent(key) : "")
  + (tabs.has(tab) ? "/" + tab : "");

const localRuntimes = [
  { id: "claude", name: "Claude Code", avatar: "crab" },
  { id: "codex", name: "Codex", avatar: "nova" },
  { id: "deepseek", name: "DeepSeek Harness", alias: "DSH", avatar: "shark" },
];
export const localPath = (runtime, sessionId, tab = "chat") => "local/" + runtime
  + (sessionId ? "/" + encodeURIComponent(sessionId) + "/" + tab : "");

// These are read-only views of observed sessions, separate from the Worker roster.
export function localGroups(data) {
  return localRuntimes.map(runtime => {
    const settings = data.observation?.find(item => item.runtime === runtime.id);
    const latest = new Map();
    for (const a of data.activities || []) {
      if (a.origin !== "external" || a.runtime !== runtime.id || !a.sessionId) continue;
      const previous = latest.get(a.sessionId);
      if (!previous || previous.updatedAt < a.updatedAt) latest.set(a.sessionId, a);
    }
    const sessions = [...latest.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return { ...runtime, settings, sessions, running: sessions.filter(a => a.status === "running").length };
  });
}

export function localTitle(a) {
  const folder = a.workspace?.split(/[\\/]/).filter(Boolean).at(-1);
  const id = a.sessionId.replace(/^session-/, "");
  return a.summary?.trim() || [folder, id.length > 8 ? id.slice(-6) : id].filter(Boolean).join(" · ");
}

export function localMatches(group, query) {
  const q = query.trim().toLowerCase();
  if (!q || [group.id, group.name, group.alias].some(v => v?.toLowerCase().includes(q))) return group.sessions;
  const matches = group.sessions.filter(a => [a.sessionId, a.workspace, a.summary, a.status].some(v => v?.toLowerCase().includes(q)));
  return matches.length ? matches : undefined;
}

export function clubRoute(hash) {
  const [route, id, key, tab] = hash.replace(/^#/, "").split("/");
  if (route !== "club") return {};
  try { return { id: decodeURIComponent(id || ""), key: tabs.has(key) ? "" : decodeURIComponent(key || ""), tab: tabs.has(key) ? key : tab }; }
  catch { return {}; }
}

export function clubMembers(settings, data, seen) {
  const list = new Map();
  const index = new Map();
  function add(worker, i, retired = false) {
    const entry = { worker, index: i, retired, sessions: [], running: 0, queued: 0, unread: 0 };
    list.set(worker.id, entry);
    return entry;
  }
  settings.workers.forEach((w, i) => add(w, i));
  if (data.meshPeers) for (const peer of data.meshPeers) {
    if (!isPack(peer.workerId) || list.has(peer.workerId) || !["consult", "worker", "draft"].includes(peer.capability)) continue;
    const worker = remoteMember(peer);
    add(worker, parseInt(worker.id.slice(-2), 16), !worker.mesh.available);
  }
  else for (const id of data.meshWorkers || data.packWorkers || []) {
    if (isPack(id) && !list.has(id)) add({ id, name: workerRef(id, data), runtime: "pack" }, list.size);
  }
  const replies = new Map(), requests = new Map(), byRequest = new Map();
  for (const m of data.messages) {
    if (m.channel === "web" && m.role === "pa" && m.replyTo) byRequest.set(m.replyTo, m);
    if (!m.traceId) continue;
    if (m.role === "user") requests.set(m.traceId, m);
    if (m.role === "pa" && ["dispatch", "retry", "schedule", "startup", "reminder"].includes(m.kind)) {
      for (const id of m.jobIds || []) replies.set(m.traceId + "/" + id, m);
    }
  }
  function start(entry, key, title) {
    const thread = { key, title, jobs: [], turns: [], unread: 0, at: 0 };
    entry.sessions.push(thread);
    return thread;
  }
  const committed = new Set();
  const outgoing = new Map((data.meshOutgoing || []).map(task => [task.jobId + "/" + task.traceId, task]));
  // Require a parent. Siblings and retries may share a trace or provider ID.
  for (const job of [...data.jobs].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))) {
    if (!job.workerId) continue;
    const remote = isPack(job.workerId);
    const receipt = remote && outgoing.get(job.id + "/" + job.traceId);
    const peerName = receipt && [receipt.name, receipt.workerName].filter(Boolean).join(" · ");
    const entry = list.get(job.workerId) || add(remote
      ? { id: job.workerId, name: peerName || workerRef(job.workerId, data), runtime: "pack" }
      : { id: job.workerId, name: job.workerId }, list.size, true);
    const parent = index.get(job.continueFrom);
    const thread = parent?.entry === entry ? parent.thread : start(entry, job.id, job.goal);
    index.set(job.id, { entry, thread });
    committed.add(job.traceId);
    const request = requests.get(job.traceId);
    const status = receipt && Object.hasOwn(receipts, receipt.status) && receipts[receipt.status];
    thread.turns.push({ job, request, reply: replies.get(job.traceId + "/" + job.id), ...(status && { remoteStatus: status }) });
    thread.jobs.push(job);
    thread.at = Math.max(thread.at, latestAt(job));
    if (isUnread(job, seen)) { thread.unread++; entry.unread++; }
    if (job.status === "running") entry.running++;
    if (job.status === "queued") entry.queued++;
  }
  // PA can clarify or decline. Keep actual replies visible even without a Worker job.
  for (const request of data.messages) {
    if (request.role !== "user" || request.channel !== "web" || committed.has(request.traceId)) continue;
    const parsed = clubRequest(request.text);
    const entry = parsed && (list.get(parsed.member) || (isPack(parsed.member) &&
      add({ id: parsed.member, name: workerRef(parsed.member, data), runtime: "pack" }, list.size, true)));
    if (!entry) continue;
    const parent = index.get(parsed.parent);
    const thread = parent?.entry === entry ? parent.thread : start(entry, "ask-" + request.id, parsed.text);
    const reply = byRequest.get(request.id);
    thread.turns.push({ request, reply });
    thread.at = Math.max(thread.at, reply?.at || request.at);
  }
  for (const entry of list.values()) {
    entry.sessions.sort((a, b) => b.at - a.at);
    for (const t of entry.sessions) {
      const at = turn => turn.request?.at ?? turn.job.createdAt;
      t.turns.sort((a, b) => at(a) - at(b));
      const { job, reply, remoteStatus } = t.turns.at(-1);
      t.preview = job?.report?.text || remoteStatus || job?.output || reply?.text || job?.goal || t.title;
      t.busy = t.jobs.some(j => j.status === "running");
      t.waiting = !job && (!reply || reply.status === "pending");
      t.active = t.busy || t.waiting || t.jobs.some(j => j.status === "queued");
      t.latest = t.jobs.at(-1);
    }
  }
  return [...list.values()].filter(m => m.worker.mesh?.access !== "deny" || m.sessions.length)
    .sort((a, b) => Number(isPack(a.worker.id)) - Number(isPack(b.worker.id))
      || (b.sessions[0]?.at || 0) - (a.sessions[0]?.at || 0));
}

// Filter whole threads so a match in a follow-up always reopens its original session.
// A matching Worker with no sessions still belongs in the unfiltered directory.
export function workerMatches({ worker, sessions }, runtime, query, filter) {
  const q = query.trim().toLowerCase();
  const exact = normalizedJobId(q);
  const contains = text => text?.toLowerCase().includes(q);
  const member = !q || !exact && [worker.name, worker.id, runtime].some(contains);
  const matches = sessions.filter(t => {
    if (filter === "unread" && !t.unread || filter === "active" && !t.active) return false;
    if (exact) return t.jobs.some(j => j.id === exact);
    return member || contains(t.title) || t.jobs.some(j => contains(j.goal) || contains(j.cwd));
  });
  return matches.length || (member && !filter) ? matches : undefined;
}

// PA and Shadow have one resident thread each. Their routes never consume a Worker ID.
export function clubTarget(hash) {
  const value = hash.replace(/^#/, "");
  const [name, arg, detail, view] = value.split("/");
  const primary = (role, tab = "chat", focus) => ({ role, tab, focus });
  const decode = id => { try { return decodeURIComponent(id || "") || undefined; } catch { return undefined; } };
  if (name === "local" && localRuntimes.some(r => r.id === arg)) {
    const key = decode(detail);
    if (detail && !key) return;
    return { role: "local", id: arg, key, tab: key && view === "trace" ? "trace" : "chat" };
  }
  if (name === "workers" && !arg || name === "club" && !arg) return { ...primary("pa"), home: true };
  if (name === "club") {
    const target = clubRoute(value);
    if (target.tab === "debug") target.tab = "trace";
    if (!target.id) return primary("pa");
    return { role: "worker", ...target,
      tab: tabs.has(target.tab) && (!isPack(target.id) || target.tab === "trace") ? target.tab : "chat" };
  }
  if (name === "club-search" || name === "traces") return primary("search", name === "traces" ? "trace" : "chat");
  if (name === "chat") return primary("pa");
  if (name === "memory" || name === "maintenance" || name === "preferences")
    return primary("pa", name === "maintenance" ? "versions" : name);
  if (name === "notes") return primary("shadow", "memory");
  if (name === "shadow") return primary("shadow", "strategy");
  if (name === "prompts") return arg === "worker" && detail
    ? clubTarget("club/" + detail + "/settings") : primary(arg === "shadow" ? "shadow" : "pa", "settings");
  if (name === "sessions" || name === "shadow-session") return primary(name === "sessions" ? "pa" : "shadow", "trace", decode(arg));
  if (name === "pa" || name === "shadow-agent") {
    const role = name === "pa" ? "pa" : "shadow";
    if (arg === "debug") return primary(role, "trace");
    if (role === "shadow" && arg === "activity") return primary(role, "activity");
    const span = arg === "trace" && detail && decode(value.split("/")[3]);
    if (span && role === "shadow") return { ...primary(role, "trace", decode(detail)), span };
    const allowed = ["memory", "versions", "trace", "settings", role === "pa" ? "preferences" : "strategy"];
    return primary(role, allowed.includes(arg) ? arg : "chat", arg === "trace" ? decode(detail) : undefined);
  }
}

export function panePath(role, tab, id, key) {
  if (role === "worker") return clubPath(id, key, tab);
  if (role === "local") return localPath(id, key, tab);
  if (role === "search") return tab === "trace" ? "traces" : "club-search";
  return (role === "pa" ? "pa" : "shadow-agent") + (!tab || tab === "chat" ? "" : "/" + tab);
}

export const pageSize = 5;
export function sessionPage(threads, size = pageSize, current) {
  const shown = threads.slice(0, size);
  if (current && threads.includes(current) && !shown.includes(current)) shown[shown.length - 1] = current;
  return shown;
}
export function dayNotes(data, workerId) {
  return data.jobs.filter(j => j.workerId === workerId && j.status === "succeeded" && j.output?.trim()
    && j.externalSource?.kind !== "webhook" && j.updatedAt >= data.workerDayStart).sort((a,b) => b.updatedAt - a.updatedAt);
}

// A new conversation exists before PA decides to dispatch. Transfer the draft
// exactly once, even if the user was looking at another member at commit time.
export function sessionDraft(drafts, memberId, session) {
  const key = memberId + "/" + (session?.key || "new");
  const first = session?.turns[0];
  if (first?.job && first.request) {
    const pending = memberId + "/ask-" + first.request.id;
    if (drafts.has(pending) && !drafts.has(key)) drafts.set(key, drafts.get(pending));
    drafts.delete(pending);
  }
  if (!drafts.has(key)) drafts.set(key, {});
  return drafts.get(key);
}
