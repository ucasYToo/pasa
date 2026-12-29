import { t as tr, locale, initializeLanguage, errorText } from "./i18n.js";
import { mountMesh, hasMeshDraft, meshBadge } from "./pack.js";
import { requestId } from "./browser-id.js";
import { channels, channelEditor, channelSummary } from "./channels.js";
import { attachTurn, renderDebugSetting } from "./club-debug.js";
import { clubTarget } from "./club-model.js";
import { clubBadge, renderClub, hasClubDrafts } from "./club.js";
import { renderOverview, openJump } from "./studio.js";
import { renderWorkers, portrait } from "./crew.js";
import { promptEditor, workerPromptPairs } from "./prompts.js";
import { modelFields, paRuntime } from "./model-fields.js";
import { directoryField } from "./directory-picker.js";
import { renderSession, renderPaHistory, paRoots, renderRequestHistory, renderConfig, renderSettingsNav } from "./admin.js";
import { renderTasks, renderChat, outcomes, jobProgress, hasPanelDrafts } from "./panels.js";
import { dailyMemoryEditor, dailyMemoryPatch, fileWorkspace, memoryReviewPanel, hasMemoryDrafts } from "./memory.js";

// Drafts stay in this tab, including drafts in panes that are no longer mounted.
const hasDrafts = () => !!chatDraft || hasPanelDrafts() || hasClubDrafts() || hasMemoryDrafts() || hasMeshDraft() || Object.keys(sections).some(dirty);
function guardDrafts(event) {
  if (hasDrafts()) {
    event.preventDefault();
    event.returnValue = true;
  }
}
window.addEventListener("beforeunload", guardDrafts);
initializeLanguage(hasDrafts, () => window.removeEventListener("beforeunload", guardDrafts));
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));
const titles = { user: tr("你", "You"), pa: "Pasa", shadow: "Shadow", worker: "Worker", system: tr("系统", "System"), external: tr("本机会话", "Local session") };
const labels = {
  queued: tr("排队中", "Queued"), running: tr("进行中", "Running"), interrupted: tr("已中断", "Interrupted"), succeeded: tr("执行结束", "Run finished"), ...outcomes, failed: tr("失败", "Failed"), cancelled: tr("已取消", "Cancelled"),
  "waiting-input": tr("等待输入", "Awaiting input"), completed: tr("已完成", "Completed"), error: tr("出错", "Error"), unknown: tr("未知", "Unknown"),
  pending: tr("核实中", "Verifying"), ready: tr("等待送达", "Awaiting delivery"), sent: tr("已送达", "Delivered"), started: tr("开始", "Start"), observed: tr("观察", "Observation"),
};
const actions = {
  message: tr("用户消息", "User message"), context: tr("准备本轮输入", "Prepare turn input"), "runtime.turn": tr("运行时轮次", "Runtime turn"), model: tr("模型调用", "Model call"), tool: tr("工具调用", "Tool call"),
  "pa.start": tr("主 Agent 启动", "PA startup"), "memory.index": tr("记忆索引", "Memory index"), "memory.daily": tr("记忆整理", "Memory review"),
  schedule: tr("PA 定时消息", "Scheduled PA message"), "shadow.brief": tr("PA 收到影子提醒", "Shadow alert received"),
  "session.start": tr("会话启动", "Session started"), "session.end": tr("会话结束", "Session ended"), "session.state": tr("会话状态", "Session status"), "turn.start": tr("轮次开始", "Turn started"),
  "turn.stop": tr("轮次停止", "Turn stopped"), "job.dispatch": tr("任务派发", "Task assigned"), "job.execute": tr("任务执行", "Task execution"), "job.resume": tr("任务恢复", "Task resumed"),
  "job.cancel": tr("任务取消", "Task cancelled"), approval: tr("审批", "Approval"), delivery: tr("结果交付", "Result delivery"), retry: tr("再次派发", "Reassigned"), "shadow.lookup": tr("Shadow 核实", "Shadow verification"),
  "reply.parse": tr("解析主助手回复", "Parse PA reply"), "shadow.request": tr("发起影子核实", "Request verification"),
  "shadow.review": tr("影子复核", "Shadow review"), "shadow.observe": tr("影子并行观察", "Parallel observation"),
  manage: tr("管理操作", "Management action"), "job.report": tr("PA 整理结果", "PA summary"),
  "shadow.wake": tr("Shadow 唤醒", "Shadow wake-up"), "shadow.cancel": tr("取消核实", "Cancel verification"), "shadow.research": tr("关注研究", "Watch research"),
};

let data = { jobs: [], activities: [], checks: [], messages: [], goals: [], findings: [], memory: [], plugins: [] };
let page = "";
let unmountMesh;
let cursor = 0;
const traces = [];
const byEvent = new Map();
const turnIndex = new Map();
const recordedTraces = new Set();

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.flat().filter(c => c != null && c !== false));
  return node;
}
const div = (name, ...children) => el("div", name, ...children);
const hint = text => el("span", "hint", text);
const row = (...children) => div("row", ...children);
const controls = (...items) => div("controls", ...items);
const badge = (text, type = "") => el("span", "badge " + type, text);
const empty = (id, text, description) => div("blank", icon(id), el("h3", "", text), description && hint(description));
const formatDate = t => new Date(t).toLocaleString(locale, { hour12: false });
const clock = t => new Date(t).toTimeString().slice(0, 8);
const recent = (a, b) => b.updatedAt - a.updatedAt;
const compact = text => text.length > 65 ? text.slice(0, 65) + "…" : text;
function status(code) {
  const tone = {
    running: "busy", pending: "busy", started: "busy", queued: "busy", interrupted: "warn", "waiting-input": "warn",
    failed: "bad", error: "bad", completed: "good", done: "good", sent: "good",
    partial: "warn", blocked: "bad", unconfirmed: "warn",
  };
  return badge(labels[code] ?? code, tone[code]);
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  svg.setAttribute("aria-hidden", "true");
  return svg;
}
function button(cls, handler, ...children) {
  const node = el("button", cls, ...children);
  node.type = "button";
  node.onclick = handler;
  return node;
}
function link(href, ...children) {
  const node = el("a", "", ...children);
  node.href = "#" + href;
  return node;
}
function reveal(node) {
  if (!node) return;
  node.scrollIntoView({ block: "center" });
  node.classList.remove("reveal");
  requestAnimationFrame(() => node.classList.add("reveal"));
}
let hideNotice;
function toast(text) {
  clearTimeout(hideNotice);
  $("#notice").textContent = text;
  $("#notice").hidden = false;
  hideNotice = setTimeout(() => { $("#notice").hidden = true; }, 4000);
}

const groups = {
  settings: {
    settings: tr("工作区与运行时", "Workspace & runtime"), goals: tr("关注与研究", "Watches & research"),
    background: tr("后台任务", "Background tasks"), recall: tr("记忆整理", "Memory review"), channels: tr("消息渠道", "Channels"), observation: tr("本地观察", "Local observation"),
    network: tr("网络", "Network"), plugins: tr("运行时与插件", "Runtimes & plugins"), service: tr("服务与账号", "Service & accounts"),
  },
};
const symbols = {
  sessions: "chat", "shadow-session": "shadow", heartbeat: "clock", traces: "traces",
  memory: "file", notes: "shadow", preferences: "stellar", maintenance: "refresh",
  settings: "runtime", prompts: "file", channels: "channels", shadow: "shadow", goals: "goals",
  background: "tasks", recall: "memory", observation: "local", network: "tree", mesh: "mesh", plugins: "plugins", service: "info",
};
const pages = { mesh: "Mesh", overview: tr("概览", "Overview"), tasks: tr("任务中心", "Tasks"), chat: tr("主对话", "PA chat"), workers: "Pasa Club", roster: tr("团队管理", "Manage team"),
  sessions: tr("主会话轨迹", "PA trace"), "shadow-session": tr("影子轨迹", "Shadow trace"), heartbeat: tr("心跳任务", "Heartbeats"), traces: tr("轨迹检索", "Trace search"),
  memory: tr("主助手记忆", "PA memory"), notes: tr("影子笔记", "Shadow notes"), prompts: tr("启动 Prompt", "Startup prompt"), shadow: tr("影子策略", "Shadow policy"),
  "club-search": tr("搜索 Club", "Search Club"), preferences: tr("快捷偏好", "Quick preferences"), ...groups.settings };
let club;
let route = "";
let chatDraft;
let chatTarget;
let assignTask = false;
let taskId, workerId;
let requestTrace, traceContext, pendingSpan;
let online = false;
let lastRefresh = null;

function navigate() {
  if (stopping) return;
  for (const dialog of document.querySelectorAll(".studio-dialog[open]")) dialog.close();
  if (location.hash === "#pack") history.replaceState(null, "", "#mesh");
  if (location.hash === "#heartbeat") history.replaceState(null, "", "#tasks/heartbeat");
  const hash = /^#mesh\/[a-f0-9]{32}$/.test(location.hash) ? "mesh" : location.hash.slice(1);
  club = clubTarget(hash);
  function routeId(prefix) {
    if (hash.startsWith(prefix)) {
      try { return decodeURIComponent(hash.slice(prefix.length)); } catch { return undefined; }
    }
  }
  taskId = routeId("tasks/");
  workerId = routeId("workers/");
  requestTrace = club?.focus;
  pendingSpan = club?.span;
  route = club ? club.role === "search" ? club.tab === "trace" ? "traces" : "club-search"
    : club.role === "pa" ? club.tab === "chat" ? "chat" : "sessions"
    : club.role === "shadow" ? "shadow-session" : "workers"
    : taskId ? "tasks" : workerId ? "roster" : Object.hasOwn(pages, hash) ? hash : "overview";
  const parent = !club && Object.keys(groups).find(k => Object.hasOwn(groups[k], route));
  page = club ? "workers" : document.querySelector('[data-page="' + route + '"]') ? route : parent;
  if (page !== "mesh" && unmountMesh) {
    unmountMesh();
    unmountMesh = undefined;
  }
  document.title = club ? "Pasa Club" : "Pasa · " + pages[route];
  for (const section of $$("[data-page]")) section.hidden = section.dataset.page !== page;
  for (const item of $$(".topnav a")) {
    if (item.hash === "#" + (club || route === "roster" ? "workers" : parent || route)) {
      item.setAttribute("aria-current", "page");
      item.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else item.removeAttribute("aria-current");
  }
  const sub = $("#subnav");
  sub.hidden = !parent;
  if (parent) renderSettingsNav(sub, { route, sections: groups[parent], symbols, el, link, icon });
  const view = $('[data-page="' + page + '"]');
  // Rebind shared Worker instructions from the current draft when changing editors.
  if (club?.tab === "settings") $("#prompt-settings").replaceChildren();
  if (route === "settings") $("#pa-settings").replaceChildren();
  if (page === "roster") $("#roster")._crewKey = undefined;
  view.scrollTop = 0;
  stopReplay();
  if (club?.tab === "trace" && !["worker", "local"].includes(club.role)) {
    $("#trace-date").value = "";
    if (route !== "traces") for (const key of fields) filters.elements[key].value = "";
    if (requestTrace) filters.elements.traceId.value = requestTrace;
    live();
  }
  drawPage();
}

function drawPage() {
  const root = $('[data-page="' + page + '"]');
  const ctx = {
    runtimeLabel: runtimeLabel(), shadowRuntimeLabel: shadowRuntimeLabel(), data, traces, route, current, online, lastRefresh, refresh, send, toast, elapsed, status, icon,
    portrait, requestTrace, technical: inspect, inspect: inspectRequest, stopService,
    el, div, row, badge, button, hint, link, settingsNotice, destinations, runtimeName, titles,
    navigate: id => { location.hash = id; }, draft: chatDraft, chatTarget, openChat, fill, scheduleBusy, updateSchedule, loadSettings, loadError,
    assign() { assignTask = true; location.hash = "tasks"; }, assignTask,
    taskId: lastRefresh ? taskId : undefined, jobProgress,
  };
  clubBadge(data);
  $("#stop-service").hidden = !data.service;
  $("#sign-out").hidden = !data.webAccess;
  const target = $("#im-state");
  const im = channelSummary(data, current?.active);
  target.lastElementChild.textContent = im.text;
  target.className = online ? im.tone : "";
  target.title = online ? im.title : tr("设置消息渠道", "Configure channels");
  if (!online && lastRefresh) target.lastElementChild.textContent = tr("IM 状态未知", "IM status unknown");
  switch (page) {
    case "overview": renderOverview(root, ctx); break;
    case "tasks":
      renderTasks(root, ctx);
      if (lastRefresh) taskId = undefined;
      assignTask = false;
      break;
    case "goals": renderGoals(); break;
    case "plugins": renderPlugins(); break;
    case "workers":
      renderClub(root, { ...ctx, club, field, runtimes, saveWorker, edits, applying, postMessage, renderPane });
      break;
    case "roster":
      renderWorkers($("#roster"), { ...ctx, field, runtimes, saveWorker, workerId, edits, applying });
      if (current && workerId) {
        workerId = undefined;
        history.replaceState(null, "", "#roster");
      }
      break;
    case "recall":
    case "channels": renderSettings(); break;
    case "settings": {
      const editing = route === "settings";
      root.classList.toggle("settings", editing);
      $("#pa-area").hidden = !editing;
      $("#other-settings").hidden = editing;
      if (editing) {
        renderDebugSetting($("#debug-settings"), ctx);
        renderSettings();
      }
      else renderConfig($("#other-settings"), ctx);
      break;
    }
    case "mesh": unmountMesh ??= mountMesh(root, ctx, signedOut); break;
  }
}
function renderPane(name, pane, ctx) {
  if (name === "chat") { renderChat(pane, ctx); chatDraft = chatTarget = undefined; }
  if (name === "preferences") renderMemory();
  if (name === "memory") fileWorkspace(pane, ctx);
  if (name === "shadow" || name === "prompts") renderSettings(name);
  if (name === "sessions") {
    const global = ctx.route === "traces";
    const shadow = ctx.club.role === "shadow";
    const activity = shadow && ctx.club.tab === "activity";
    $("#session-heading").hidden = $("#session-state").hidden = global || (shadow && !activity && !ctx.requestTrace);
    if (!$("#session-state").hidden) renderSession($("#session-state"), ctx, $("#session-heading"));
    traceContext = ctx;
    renderPaHistory($("#pa-history"), ctx);
    $("#trace-panel").hidden = activity || ctx.route === "sessions";
    $("#request-history").hidden = true;
    if (!$("#trace-panel").hidden) renderTrace();
  }
}
window.addEventListener("hashchange", navigate);
$("#jump").onclick = () => openJump({ pages, symbols, data, current, el, div, icon, hint, button, link, portrait });
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $("#jump kbd").textContent = "Ctrl K";
window.addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && !e.isComposing && e.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) {
    e.preventDefault();
    $("#jump").click();
  }
});

function openChat(message) {
  chatTarget = message ?? "latest";
  if (route === "chat") drawPage();
  else location.hash = "chat";
}

function fill(text) {
  chatDraft = text;
  openChat();
}

async function postMessage(text, id, workerCwd) {
  const result = await fetch("/api/messages", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, id, workerCwd }),
  });
  if (!result.ok) {
    const failure = new Error(tr("提交失败", "Could not submit"));
    if (result.status === 400) {
      const body = await result.json().catch(() => null);
      if (typeof body?.error === "string") failure.detail = errorText(body.error);
    }
    throw failure;
  }
}

const sentCommands = new Set();
let retry;
async function send(text, fromForm = false) {
  const id = retry?.text === text ? retry.id : requestId();
  if (route !== "chat") sentCommands.add(id);
  try {
    await postMessage(text, id);
    retry = null;
    refresh();
    return true;
  } catch (error) {
    retry = { text, id };
    toast(error.detail || (fromForm ? tr("提交失败，请检查服务连接或消息长度后重试。", "Check the connection and message length, then try again.") : tr("命令提交失败，请检查本地服务。", "Command failed. Check the local service.")));
    return false;
  }
}
function command(title, value, warning = "") {
  return button(warning ? "link danger" : "link", () => {
    if (!warning || confirm(warning)) send(value);
  }, title);
}
function activityItems() {
  const external = data.activities.filter(a => a.origin === "external");
  const managed = data.jobs.map(job => ({
    origin: "pasa", jobId: job.id, status: job.status, summary: job.goal, updatedAt: job.updatedAt, job,
  }));
  return [...managed, ...external].sort(recent);
}
$$("[data-command]").forEach(b => { b.onclick = () => send(b.dataset.command); });
for (const [id, name, key, value] of [["watch", "watch", "file", "keyword"], ["remember", "remember", "key", "value"]]) {
  const form = $("#" + id);
  form.onsubmit = async event => {
    event.preventDefault();
    const fields = new FormData(form);
    const k = fields.get(key).trim();
    const v = fields.get(value).trim();
    if (!k || !v) return toast(tr("请填写完整内容。", "Complete the required fields."));
    if (await send(`/${name} ${k} ${v}`, true)) form.reset();
  };
}
function renderGoals() {
  const available = data.plugins.includes("shadow-goals");
  for (const node of $$("[data-page=goals] .page-heading button, #watch input, #watch button")) node.disabled = !available;
  $("#goal-list").replaceChildren(...data.goals.map(g => div("sheet",
    row(badge(g.enabled ? tr("关注中", "Watching") : tr("已暂停", "Paused"), g.enabled ? "good" : ""), el("strong", "", g.id + " · " + g.keyword)),
    el("p", "mono", g.file),
    el("p", "hint", tr(`今日剩余 ${g.remainingToday} 次研究`, "{0} checks left today", g.remainingToday) + (g.deferredUntil ? tr(" · 延至 ", " · Until ") + formatDate(g.deferredUntil) : "")),
    g.problem && el("p", "danger", g.problem),
    controls(g.enabled ? command(tr("暂停关注", "Pause"), "/pause " + g.id) : command(tr("恢复关注", "Resume"), "/follow " + g.id),
      command(tr("撤销关注", "Remove watch"), "/unwatch " + g.id, tr("撤销后会删除该目标的研究记录。确认撤销？", "Remove this watch and its research history?"))))));
  if (!data.goals.length) $("#goal-list").append(empty("goals", available ? tr("暂无关注", "No watches yet") : tr("主动关注已关闭", "Watches are off"),
    available ? tr("添加文件和关键词即可开始。", "Add a file and a keyword to start.") : link("shadow", tr("前往 Shadow 设置启用主动关注", "Enable watches in Shadow settings"), icon("arrow"))));
  const deliveries = { pending: tr("待投递", "Pending delivery"), sent: tr("已送达", "Delivered"), cancelled: tr("已取消通知", "Notification cancelled"), silent: tr("静默", "Quiet") };
  $("#findings").replaceChildren(...data.findings.map(f => div("sheet" + (f.important ? " standout" : ""),
    row(badge(f.important ? tr("重要", "Important") : tr("普通更新", "Update"), f.important ? "busy" : ""),
      hint(f.goalId + " / " + f.id + " · " + deliveries[f.delivery]), hint(formatDate(f.at))),
    el("p", "", f.summary), el("p", "hint", f.file + " · " + f.reason), el("p", "mono", f.evidence),
    recordedTraces.has(f.traceId) && button("link", () => inspect({ traceId: f.traceId }), icon("traces"), tr("运行轨迹", "Execution trace")))));
  if (!data.findings.length) $("#findings").append(empty("shadow", tr("还没有变化记录", "No changes yet"), tr("文件更新后可以查看判断理由和证据。", "After a file changes, review the assessment and evidence here.")));
}
function renderMemory() {
  $("#memory-list").replaceChildren(...[...data.memory].sort(recent).map(m => div("sheet",
    row(el("h3", "", m.key), hint(formatDate(m.updatedAt))), el("p", "", m.value),
    controls(button("link", () => {
      const form = $("#remember");
      form.elements.key.value = m.key;
      form.elements.value.value = m.value;
      form.elements.value.focus();
    }, tr("编辑", "Edit")), command(tr("删除", "Delete"), "/forget " + m.key, tr("删除这条记忆？", "Delete this memory?"))))));
  if (!data.memory.length) $("#memory-list").append(empty("memory", tr("尚未保存记忆", "No saved memories"), tr("可以先记下你喜欢的回复风格。", "Try saving how you like to receive replies.")));
}
function renderPlugins() {
  $("#plugins-info").replaceChildren(
    div("sheet standout", row(icon("runtime"), el("strong", "", data.runtime || tr("未知", "Unknown")), badge(tr("当前运行时", "Active runtime"), "busy"))),
    el("h2", "", tr("已加载插件 · ", "Loaded plugins · ") + data.plugins.length),
    div("plugin-grid", data.plugins.map(id => div("sheet",
      row(el("span", "avatar", icon(id.startsWith("runtime-") ? "runtime" : "plugins")), el("code", "", id))))));
}

// One chronological cursor feeds both views. Replay freezes its position while new events arrive.
const fields = ["traceId", "sessionId", "jobId", "runtime"];
const filters = $("#filters");
const scrub = $("#scrub");
let mode = "timeline";
let replayAt = null;
let playing;
let limit = 100;
let filtered = [];

function stopReplay() {
  clearInterval(playing);
  playing = undefined;
}
function live() {
  stopReplay();
  replayAt = null;
  limit = 100;
}
function inspectRequest(criteria) {
  const id = criteria.traceId || (criteria.jobId && data.jobs.find(job => job.id === criteria.jobId)?.traceId);
  if (!id || !paRoots(data, traces, true).has(id)) return inspect(criteria);
  if (requestTrace === id) $("#pa-history").scrollIntoView({ block: "start" });
  else location.hash = "sessions/" + encodeURIComponent(id);
}
function inspect(criteria) {
  $("#trace-date").value = "";
  for (const key of fields) filters.elements[key].value = criteria[key] ?? "";
  live();
  location.hash = "traces";
  if (route === "traces") renderTrace();
  $("[data-club-pane=sessions]").scrollTop = 0;
}
function filterLink(key, value) {
  return value ? button("link", () => inspect({ [key]: value }), value) : tr("未提供", "Unavailable");
}
function traceFilters() {
  const day = $("#trace-date").value;
  const entries = fields.map(key => [key, filters.elements[key].value.trim().toLowerCase()]).filter(([, value]) => value);
  const tests = entries.map(([key, value]) => {
    const exact = traces.some(e => e[key]?.toLowerCase() === value);
    return e => exact ? e[key]?.toLowerCase() === value : e[key]?.toLowerCase().includes(value);
  });
  const selected = traces.filter(e => (!day || calendarDate(e.occurredAt) === day) && tests.every(test => test(e)));
  if (route === "traces") return selected;
  return selected.filter(e => e.actor === "shadow" && (!requestTrace || e.traceId === requestTrace));
}
function jump(event) {
  const position = filtered.indexOf(event);
  if (position < 0 || (replayAt != null && position >= replayAt)) {
    inspect({ traceId: event.traceId });
    if (route !== "traces") {
      window.addEventListener("hashchange", () => jump(event), { once: true });
      return;
    }
  }
  limit = filtered.length;
  renderTrace();
  const target = document.getElementById("event-" + event.sequence);
  if (!target) return;
  target.open = true;
  for (let parent = target.parentElement.closest("details"); parent; parent = parent.parentElement.closest("details")) parent.open = true;
  reveal(target);
}
function elapsed(ms) {
  if (ms == null) return "—";
  if (ms >= 60000) return Math.floor(ms / 60000) + tr(" 分 ", " min ") + Math.floor(ms / 1000 % 60) + tr(" 秒", " sec");
  return ms < 1000 ? Number(ms.toFixed(2)) + " ms" : (ms / 1000).toFixed(2) + " s";
}
function calendarDate(at) {
  const d = new Date(at);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
}
function actionTitle(e) {
  if (e.plugin === "webhook" && e.operation === "message") return tr("Webhook 外部事件", "External webhook");
  return e.operation === "tool" ? tr("工具 · ", "Tool · ") + (e.toolName || tr("名称未记录", "Name not recorded")) : actions[e.operation] || e.operation;
}
function describeEvent(e) {
  const usage = e.usage || {};
  const cause = byEvent.get(e.causationId);
  const parent = e.parentSpanId && traces.find(t => t.traceId === e.traceId && t.spanId === e.parentSpanId);
  const fields = [
    [tr("事件", "Event"), "#" + e.sequence + " · " + e.id],
    [tr("记录时间", "Recorded at"), formatDate(e.occurredAt) + "." + String(e.occurredAt % 1000).padStart(3, "0")],
    [tr("操作", "Action"), e.operation + " · " + e.phase], [tr("角色 / 插件", "Role / plugin"), e.actor + " / " + e.plugin],
    [tr("运行时", "Runtime"), filterLink("runtime", e.runtime)], [tr("耗时", "Duration"), e.durationMs == null ? tr("未报告", "Not reported") : elapsed(e.durationMs)],
    [tr("轨迹 ID", "Trace ID"), filterLink("traceId", e.traceId)], [tr("会话 ID", "Session ID"), filterLink("sessionId", e.sessionId)],
    [tr("任务编号", "Task ID"), filterLink("jobId", e.jobId)], ["Span", e.spanId],
    [tr("父 Span", "Parent span"), parent ? button("link", () => jump(parent), "#" + parent.sequence + " · " + parent.spanId) : e.parentSpanId || tr("无", "None")],
    [tr("原因事件", "Cause"), cause ? button("link", () => jump(cause), "#" + cause.sequence + " · " + cause.id) : e.causationId || tr("无", "None")],
    [tr("输入 token", "Input tokens"), usage.inputTokens ?? tr("未报告", "Not reported")], [tr("输出 token", "Output tokens"), usage.outputTokens ?? tr("未报告", "Not reported")],
    [tr("缓存 token", "Cached tokens"), usage.cachedInputTokens ?? tr("未报告", "Not reported")], [tr("费用 USD", "Cost (USD)"), usage.costUSD ?? tr("未报告", "Not reported")],
  ];
  if (e.operation === "tool") fields.push([tr("工具名", "Tool name"), e.toolName || tr("名称未记录", "Name not recorded")]);
  const webhook = e.operation === "message" && e.plugin === "webhook";
  if (webhook || e.operation === "schedule" || e.operation === "shadow.brief") {
    const source = data.paInputs?.find(m => m.traceId === e.traceId && m.spanId === e.spanId);
    if (source?.name) fields.push([webhook ? "Webhook" : tr("定时规则", "Schedule"), source.name]);
    fields.push([tr("主 Agent 收到的消息", "Message received by PA"), source?.text || tr("正文未保留", "Content not retained")]);
  }
  return el("dl", "", fields.flatMap(([name, value]) => [el("dt", "", name), el("dd", "", value)]));
}
function eventRow(e, expanded) {
  const time = clock(e.occurredAt) + "." + String(e.occurredAt % 1000).padStart(3, "0");
  const summary = el("summary", "", icon("down"), el("span", "mono", time),
    el("strong", "", actionTitle(e)),
    el("span", "", (e.plugin === "webhook" ? "Webhook" : titles[e.actor] || e.actor) + (e.jobId ? " · " + e.jobId : "")),
    el("span", "hint", e.runtime || e.plugin), status(e.phase), el("span", "", elapsed(e.durationMs)));
  const node = el("details", "event", summary);
  node.dataset.kind = e.operation;
  if (e.usage) {
    const meter = [[tr("输入", "Input"), e.usage.inputTokens], [tr("缓存", "Cached"), e.usage.cachedInputTokens],
      [tr("输出", "Output"), e.usage.outputTokens], ["USD", e.usage.costUSD]]
      .filter(([, value]) => value != null).map(([name, value]) => name + " " + value);
    if (meter.length) summary.children[2].append(el("small", "", meter.join(" · ")));
  }
  node.id = "event-" + e.sequence;
  const turn = e.operation === "runtime.turn" || e.operation === "model"
    ? turnIndex.get(e.traceId)?.get(e.operation === "model" ? e.parentSpanId : e.spanId) : null;
  if (turn && data.debug) {
    summary.children[2].append(el("small", "turn-hint", tr("输入与输出", "Input & output")));
    attachTurn(node, turn, traceContext, node, document.getElementById(node.id));
  }
  node.open = expanded.has(node.id);
  if (node.open) node.append(describeEvent(e));
  node.ontoggle = () => {
    if (node.open && !node.querySelector("dl")) node.append(describeEvent(e));
  };
  return node;
}
function spanTree(events, expanded, folded) {
  const spans = new Map();
  for (const e of events) {
    const key = e.traceId + "/" + e.spanId;
    if (!spans.has(key)) spans.set(key, { events: [], children: [] });
    spans.get(key).events.push(e);
  }
  const roots = [];
  for (const span of spans.values()) {
    const e = span.events[0];
    const parent = e.parentSpanId && spans.get(e.traceId + "/" + e.parentSpanId);
    if (parent) parent.children.push(span);
    else roots.push(span);
  }
  function branch(span) {
    const first = span.events[0];
    const last = span.events.at(-1);
    const summary = el("summary", "", icon("down"), el("strong", "", actionTitle(first)),
      hint(titles[first.actor] + " · " + (first.jobId || first.traceId.slice(0, 8))), status(last.phase), hint(elapsed(last.durationMs)));
    const children = div("children", ...span.events.map(e => eventRow(e, expanded)), ...span.children.map(branch));
    const node = el("details", "span", summary, children);
    node.id = "span-" + first.sequence;
    node.open = !folded.has(node.id);
    return node;
  }
  return roots.map(branch);
}
function renderTrace() {
  if (route === "sessions") return;
  const id = filters.elements.traceId.value.trim();
  const jobId = filters.elements.jobId.value.trim();
  const focus = id ? (recordedTraces.has(id) ? id : undefined) : data.jobs.find(j => j.id === jobId)?.traceId;
  renderRequestHistory($("#request-history"), { ...traceContext, requestTrace: focus });
  filtered = traceFilters();
  if (replayAt != null) replayAt = Math.min(filtered.length, replayAt);
  const count = replayAt ?? filtered.length;
  const inTree = mode === "tree";
  const container = $("#trace-list");
  const expanded = new Set($$(".event[open]").map(n => n.id));
  const folded = new Set($$(".span:not([open])").map(n => n.id));
  $("#timeline").setAttribute("aria-pressed", String(!inTree));
  $("#tree-mode").setAttribute("aria-pressed", String(inTree));
  $("#live").setAttribute("aria-pressed", String(replayAt == null));
  const observed = filtered.slice(0, count);
  const models = observed.filter(e => e.operation === "model").length;
  const tools = observed.filter(e => e.operation === "tool" && e.phase === "started").length;
  $("#trace-count").textContent = tr(`${count} / ${filtered.length} 个事件`, "{0} / {1} events", count, filtered.length) +
    (models ? tr(" · 模型报告 ", " · Model reports ") + models : "") + (tools ? tr(" · 工具调用 ", " · Tool calls ") + tools : "");
  $("#replay").textContent = playing ? tr("暂停", "Pause") : count > 0 && count < filtered.length ? tr("继续", "Resume") : tr("回放", "Replay");
  $("#replay").disabled = scrub.disabled = !filtered.length;
  scrub.max = filtered.length;
  scrub.value = count;
  if (!count) {
    container.replaceChildren(empty("traces", filtered.length ? tr("回放起点", "Replay from") : tr("暂无匹配的轨迹", "No matching events"), traces.length ? tr("调整筛选条件或回放进度。", "Try changing the filters or playback position.") : tr("发起对话或派发任务后，运行轨迹会在这里显示。", "Start a conversation or assign a task to see its trace.")));
    return;
  }
  const focusTurn = pendingSpan && filtered.findLast(e => e.operation === "runtime.turn" && e.spanId === pendingSpan);
  if (focusTurn) {
    limit = Math.max(limit, count - filtered.indexOf(focusTurn));
    expanded.add("event-" + focusTurn.sequence);
    pendingSpan = undefined;
  }
  const visible = filtered.slice(Math.max(0, count - limit), count);
  const rows = inTree ? spanTree(visible, expanded, folded) : visible.map(e => eventRow(e, expanded));
  if (count > limit) rows.unshift(button("secondary", () => { limit += 150; renderTrace(); }, tr("加载更早的事件", "Load earlier events")));
  const section = $("[data-club-pane=sessions]");
  const pinned = section.scrollHeight - section.clientHeight - section.scrollTop < 30;
  container.replaceChildren(...rows);
  if (focusTurn) {
    const target = document.getElementById("event-" + focusTurn.sequence);
    for (let parent = target.parentElement.closest("details"); parent; parent = parent.parentElement.closest("details")) parent.open = true;
    target.scrollIntoView({ block: "start" });
  } else if ((pinned && section.scrollTop > 0) || playing) section.scrollTop = section.scrollHeight;
}
filters.oninput = () => { live(); renderTrace(); };
filters.onsubmit = event => event.preventDefault();
filters.onreset = () => { live(); queueMicrotask(renderTrace); };
$("#timeline").onclick = () => { mode = "timeline"; renderTrace(); };
$("#tree-mode").onclick = () => { mode = "tree"; renderTrace(); };
$("#live").onclick = () => {
  live();
  renderTrace();
  const section = $("[data-club-pane=sessions]");
  section.scrollTop = section.scrollHeight;
};
scrub.oninput = () => { stopReplay(); replayAt = Number(scrub.value); renderTrace(); };
$("#replay").onclick = () => {
  if (playing) stopReplay();
  else {
    if (replayAt == null || replayAt >= filtered.length) replayAt = 0;
    playing = setInterval(() => {
      ++replayAt;
      if (replayAt >= filtered.length) stopReplay();
      renderTrace();
    }, 500);
  }
  renderTrace();
};

let refreshing = false;
let pending = false;
async function json(path) {
  const response = await fetch(path);
  if (response.status === 401) signedOut();
  if (!response.ok) throw new Error("Unavailable");
  return response.json();
}
const activeRuntime = () => data.runtime ?? (current?.paTemplate && paRuntime(current.active.pa, current.paTemplate));
function runtimeLabel() {
  const runtime = activeRuntime();
  return runtimes[runtime] ?? runtime ?? tr("读取中", "Loading");
}
function shadowRuntimeLabel() {
  const runtime = data.shadowSession?.runtimeId ?? current?.active?.shadowRuntime;
  if (runtime === "inherit") return runtimeLabel();
  return runtimes[runtime] ?? runtime ?? runtimeLabel();
}
const logout = $("#sign-out");
logout.title = tr("退出登录，保持服务运行", "Sign out and keep Pasa running");
logout.setAttribute("aria-label", logout.title);
let leaving = false;
function signedOut() {
  if (leaving) return;
  leaving = true;
  stream.close();
  window.removeEventListener("beforeunload", guardDrafts);
  document.body.hidden = true;
  location.reload();
}
logout.onclick = async () => {
  if (hasDrafts() && !confirm(tr("退出登录会丢弃未保存的修改，继续吗？", "Signing out discards unsaved changes. Continue?"))) return;
  logout.disabled = true;
  try {
    const res = await fetch("/api/logout", { method: "POST", headers: { "content-type": "application/json" },
      body: "{}", redirect: "error", signal: AbortSignal.timeout(5000) });
    if (res.ok || res.status === 401) return signedOut();
  } catch { /* Keep the current session visible if sign-out was not confirmed. */ }
  logout.disabled = false;
  toast(tr("未能确认退出登录，请检查连接后重试。", "Sign-out unconfirmed. Check the connection and try again."));
};
const stopLabel = tr("停止 Pasa", "Stop Pasa");
const power = $("#stop-service");
power.title = stopLabel;
power.setAttribute("aria-label", stopLabel);
power.onclick = stopService;
let stopping = false;

function stopService() {
  const instanceId = data.service?.instanceId;
  if (!instanceId || stopping) return;
  const error = el("p");
  error.setAttribute("role", "alert");
  const cancel = button("secondary", () => dialog.close(), tr("取消", "Cancel"));
  const confirm = button("primary confirm-stop", async () => {
    confirm.disabled = cancel.disabled = true;
    try {
      const response = await fetch("/api/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instanceId }),
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      const body = await response.json();
      if (response.status === 202 && body.stopping) return showStopping(instanceId);
      error.textContent = errorText(body.error) || tr("无法停止服务。", "Unable to stop Pasa.");
    } catch {
      error.textContent = tr("未收到停止回执，请检查本机服务。", "No stop receipt received. Check the local service.");
    } finally { confirm.disabled = cancel.disabled = false; }
  }, stopLabel);
  const dialog = el("dialog", "studio-dialog stop-dialog",
    el("h2", "", icon("power"), tr("停止 Pasa？", "Stop Pasa?")),
    el("p", "", current?.preview
      ? tr("本次试用的会话和任务将被清空。", "This will clear your demo conversations and tasks.")
      : tr("本机控制台、IM 连接、影子和定时任务都会停止。进行中的对话和任务可能中断。登录自启动设置保持不变。", "The console, messaging connections, Shadow and schedules will stop. Active conversations and tasks may be interrupted. Your start at login setting will stay the same.")),
    error, el("footer", "", cancel, confirm));
  dialog.setAttribute("aria-label", stopLabel);
  dialog.oncancel = event => { if (confirm.disabled) event.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  cancel.focus();
}

// All open tabs, including those stopped from another terminal, leave reconnect mode.
async function showStopping(instanceId) {
  if (stopping || data.service?.instanceId !== instanceId) return;
  stopping = true;
  stream.close();
  stopReplay();
  for (const dialog of $$("dialog[open]")) dialog.close();
  const title = el("h2", "", tr("正在停止 Pasa…", "Stopping Pasa…"));
  const note = el("p", "", tr("正在关闭本机服务。", "Closing the local service."));
  const dialog = el("dialog", "studio-dialog stop-dialog ended", title, note);
  dialog.setAttribute("aria-live", "polite");
  dialog.oncancel = e => e.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200));
    try {
      const response = await fetch("/api/service", { signal: AbortSignal.timeout(1000), redirect: "error" });
      if (!response.ok || (await response.json()).instanceId !== instanceId) break;
    } catch (error) {
      if (error.name === "TimeoutError") break;
      title.textContent = tr("Pasa 已停止", "Pasa stopped");
      note.textContent = tr("可以关闭此页。需要时用原来的启动命令重新打开 Pasa。", "You can close this tab. To start Pasa again, run the original launch command.");
      return;
    }
  }
  note.textContent = tr("端口仍在使用，请检查本机服务状态。", "The port is still in use. Check the local service.");
  dialog.append(el("footer", "", button("secondary", () => location.reload(), tr("刷新", "Refresh"))));
}

function connection(ok) {
  online = ok;
  $("#connection").title = ok ? tr("本地服务已连接 · ", "Connected · ") + data.runtime : tr("本地服务重连中", "Reconnecting to local service");
  $("#runtime").textContent = ok ? runtimeLabel() + (data.session?.startedAt ? tr(" · 运行中", " · Running") : "") : tr("重连中", "Reconnecting");
  $("#connection").classList.toggle("online", ok);
}
async function refresh() {
  if (stopping) return;
  if (refreshing) { pending = true; return; }
  refreshing = true;
  try {
    const [next, delta] = await Promise.all([json("/api/state"), json("/api/traces?after=" + cursor)]);
    data = next;
    if (data.service?.stopping) return showStopping(data.service.instanceId);
    for (const event of delta) {
      if (byEvent.has(event.id)) continue;
      byEvent.set(event.id, event);
      if (event.operation === "runtime.turn") {
        if (!turnIndex.has(event.traceId)) turnIndex.set(event.traceId, new Map());
        turnIndex.get(event.traceId).set(event.spanId, event);
      }
      recordedTraces.add(event.traceId);
      traces.push(event);
      cursor = Math.max(cursor, event.sequence);
    }
    if (delta.length) {
      const date = $("#trace-date");
      const currentDate = date.value;
      const days = [...new Set(traces.map(e => calendarDate(e.occurredAt)))].sort().reverse();
      date.replaceChildren(new Option(tr("全部日期", "All dates"), ""), ...days.map(day => new Option(day, day)));
      date.value = currentDate;
    }
    if (delta.length) for (const key of fields) {
      const values = new Set(traces.map(e => e[key]).filter(Boolean));
      $("#" + key + "s").replaceChildren(...Array.from(values, value => new Option(value, value)));
    }
    const active = activityItems().filter(a => a.status === "running" || a.status === "queued").length;
    $("#active-count").textContent = active;
    $("#active-count").hidden = !active;
    meshBadge($("#mesh-count"), data.meshPending);
    for (const message of data.messages) {
      if (message.role === "pa" && message.kind === "system" && message.status === "failed") {
        message.text = errorText(message.text);
      }
      if (message.channel === "web" && message.role === "pa" && message.status !== "pending"
          && sentCommands.delete(message.replyTo) && !message.quiet && route !== "chat") toast(compact(message.text));
    }
    lastRefresh = Date.now();
    connection(stream.readyState === EventSource.OPEN);
    if (data.settingsRevision != null && data.settingsRevision !== settingsRevision && !applying && !saving && !scheduleBusy) {
      await loadSettings();
    } else drawPage();
  } catch (error) {
    console.warn(tr("本地工作台刷新失败", "Unable to refresh the local console"), error);
    connection(false);
  } finally {
    refreshing = false;
    if (pending) { pending = false; refresh(); }
  }
}

// Preferences are applied to the running host explicitly. Keep unsaved form edits independent of SSE snapshots.
const destinations = { none: tr("仅本地", "Local only"), ...channels };
const runtimes = { inherit: tr("跟随 PA", "Use PA settings"), codex: "Codex", claude: "Claude Code", deepseek: "DeepSeek Harness",
  "fake-stream": tr("fake-stream · 测试", "fake-stream · Test"), "fake-echo": tr("fake-echo · 测试", "fake-echo · Test") };
const paRuntimeFields = ["pa.runtime", "pa.cwd", "pa.model", "pa.effort"];
const shadowRuntimeFields = ["shadowRuntime", "shadow.model", "shadow.effort"];
const sections = {
  prompts: ["paPrompt", "shadowPrompt", "pa.avatar", "shadow.avatar"], settings: [...paRuntimeFields, ...shadowRuntimeFields],
  channels: ["im", "connections", "notifyId"], workers: ["workers", "defaultWorker"],
  recall: ["dailyMemory.time", "dailyMemory.prompt"],
  shadow: ["reactive", "proactive", "shareActivity", "timeoutMs", "intervalMs", "cooldownMs", "dailyBudget"].map(k => "shadow." + k),
};
const settingRoots = { prompts: "#prompt-settings", settings: "#pa-settings", channels: "#channel-settings", shadow: "#shadow-settings", recall: "#daily-memory-settings" };
let current;
let edits;
let settingsRevision;
let scheduleBusy = false;
let loadError = false;

let applying = false;
let saving = false;
let rebindPending = false;
// Club appearance, runtime and patrol policy share storage but have separate Save buttons.
function fieldAt(model, path) {
  const [group, key] = path.split(".");
  return key ? [model[group], key] : [model, group];
}
function valueAt(model, path) {
  const [parent, key] = fieldAt(model, path);
  return parent[key];
}
const differsAt = (first, second, path) => JSON.stringify(valueAt(first, path)) !== JSON.stringify(valueAt(second, path));
function copyField(path, source, target) {
  const value = valueAt(source, path);
  const [parent, key] = fieldAt(target, path);
  if (value === undefined) delete parent[key];
  else parent[key] = structuredClone(value);
}
function changed(section, first, second) {
  return sections[section].some(k => differsAt(first, second, k)) ||
    (section === "prompts" && workerPromptPairs(first, second).some(([a, b]) => a.instructions !== b.instructions));
}
function copySection(section, source, target) {
  for (const k of sections[section]) copyField(k, source, target);
  if (section === "prompts") {
    for (const [a, b] of workerPromptPairs(source, target)) b.instructions = a.instructions;
  }
}
const dirty = section => current && changed(section, edits, current.settings);
const meta = (name, value) => div("", el("span", "", name), el("strong", "", value));
const stateText = on => on ? tr("已开启", "On") : tr("已关闭", "Off");
function runtimeName(worker) {
  return worker.runtime === "inherit" ? tr("跟随 PA · ", "Use PA settings · ") + runtimeLabel() : runtimes[worker.runtime];
}
const profileLabel = () => current.profile === "临时配置" ? tr("临时配置", "Temporary profile") : current.profile;
function settingsNotice() {
  if (loadError) return div("settings-alert error", icon("info"), div("grow", tr("读取本地设置失败。", "Could not load local settings.")), button("secondary", loadSettings, tr("重试", "Retry")));
  if (!current || !(current.error || current.pending || rebindPending || applying)) return null;
  const missing = current.missingEnv.length > 0;
  const pending = Object.keys(sections).filter(s => changed(s, current.settings, current.active)).map(s => pages[s]);
  const title = applying ? tr("正在重载本地服务…", "Reloading the local service…") : errorText(current.error) || tr("已保存，等待重载", "Saved, awaiting reload");
  const detail = applying ? tr("服务恢复后，页面会自动刷新。", "This page will refresh when the service is ready.") : missing ?
    tr("请在启动 Pasa 的环境中设置 ", "Set ") + current.missingEnv.join("、") + tr("，然后重新启动 Pasa。", " in the Pasa launch environment, then restart Pasa.") :
    pending.length ? pending.join("、") + tr(" 将在重载后生效。沿用同一任务库和主账号会保留对话列表。", " will take effect after reload. Chats stay available with the same database and primary account.") :
    rebindPending ? tr("已重新授权微信，重载后使用新凭据。", "WeChat reconnected. Reload to use the new credentials.") : profileLabel();
  const apply = button("secondary", applySettings, tr("重载并生效", "Apply & reload"));
  apply.disabled = applying || missing || saving;
  return div("settings-alert" + (current.error ? " error" : ""), icon("info"),
    div("grow", el("strong", "", title), el("p", "", detail)), (current.pending || rebindPending) && apply);
}
function receiveSettings(snapshot) {
  const next = structuredClone(snapshot.settings);
  if (current) {
    // PA can update one role while a different role or settings page has unsaved edits.
    for (const key of Object.values(sections).flat()) {
      if (key !== "workers" && differsAt(edits, current.settings, key)) copyField(key, edits, next);
    }

    const prior = new Map(current.settings.workers.map(w => [w.id, w.instructions]));
    for (const [draft, saved] of workerPromptPairs(edits, next)) {
      if (draft.instructions !== prior.get(draft.id)) saved.instructions = draft.instructions;
    }
  }
  edits = next;
  current = snapshot;
  settingsRevision = snapshot.revision ?? data.settingsRevision;
  loadError = false;
}
let settingsRequest = 0;
async function loadSettings() {
  const request = ++settingsRequest;
  const stale = () => request !== settingsRequest || applying || saving || scheduleBusy;
  try {
    const snapshot = await json("/api/settings");
    if (stale()) return;
    receiveSettings(snapshot);
  } catch {
    if (stale()) return;
    loadError = true;
  }
  const focused = document.activeElement;
  const editor = focused?.closest(".edit-form");
  redrawSettings();
  if (editor && focused.name) {
    const elements = visibleEditor()?.elements;
    const field = focused.type === "radio" ? Array.from(elements || []).find(el => el.name === focused.name && el.checked)
      : elements?.namedItem(focused.name);
    field?.focus({ preventScroll: true });
    if (field && focused.selectionStart != null) {
      field.setSelectionRange(focused.selectionStart, focused.selectionEnd);
      field.scrollTop = focused.scrollTop;
    }
  }
}
function redrawSettings() {
  for (const root of Object.values(settingRoots)) $(root).replaceChildren();
  drawPage();
}
async function postSettings(url, value) {
  const response = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value),
  });
  if (response.status === 202) return;
  const body = await response.json();
  if (!response.ok) throw new Error(errorText(body.error) || tr("配置未保存。", "Settings were not saved."));
  return body;
}
async function updateSchedule(change, errorNode) {
  const fail = message => {
    if (errorNode) errorNode.textContent = message;
    else toast(message);
  };
  if (scheduleBusy || saving || applying) return fail(tr("请等当前设置操作完成后再试。", "Wait for the current settings operation to finish."));
  scheduleBusy = true;
  ++settingsRequest;
  drawPage();
  try {
    receiveSettings(await postSettings("/api/schedules", change));
    toast(change.save ? tr("定时规则已保存。", "Schedule saved.") : change.remove ? tr("规则已删除。", "Schedule deleted.") : change.enabled ? tr("规则已启用。", "Schedule enabled.") : tr("规则已暂停。", "Schedule paused."));
    return true;
  } catch (error) {
    fail(error.message || tr("规则修改失败，请检查本地服务。", "Could not update the schedule. Check the local service."));
  } finally {
    scheduleBusy = false;
    redrawSettings();
  }
}
const roleFields = key => key === "paPrompt" ? [key, "pa.avatar", ...paRuntimeFields] : [key, "shadow.avatar", ...shadowRuntimeFields];
function copyRole(key, from, to) {
  for (const field of roleFields(key)) copyField(field, from, to);
}
function saveDraft(next) {
  // Chat can change these fields between refreshes. Only send explicit changes.
  delete next.schedules;
  next.dailyMemory = dailyMemoryPatch(next.dailyMemory, current.settings.dailyMemory);
  const savedReview = new Map(current.settings.workers.map(w => [w.id, w.memoryReview]));
  next.workers = next.workers.map(({ memoryReview, ...w }) =>
    memoryReview === savedReview.get(w.id) ? w : { ...w, memoryReview });
  for (const role of ["pa", "shadow"]) {
    if (next[role].avatar === current.settings[role].avatar) delete next[role].avatar;
    const key = role + "Prompt";
    if (next[key] === current.settings[key]) delete next[key];
  }
  return postSettings("/api/settings", next);
}
async function saveSettings(event) {
  event.preventDefault();
  if (saving || applying || scheduleBusy) return;
  const form = event.currentTarget;
  const section = form.dataset.section;
  const next = structuredClone(current.settings);
  const promptKey = form.dataset.prompt;
  if (promptKey) copyRole(promptKey, edits, next);
  else copySection(section, edits, next);
  const avatarOnly = promptKey && roleFields(promptKey).every(k => k.endsWith(".avatar") || !differsAt(next, current.settings, k));
  saving = true;
  ++settingsRequest;
  form.inert = true;
  try {
    const snapshot = await saveDraft(next);
    if (promptKey) copyRole(promptKey, snapshot.settings, edits);
    else copySection(section, snapshot.settings, edits);
    receiveSettings(snapshot);
    toast(avatarOnly ? tr("头像已更新。", "Avatar updated.") :
      section === "recall" ? tr("已保存记忆整理设置。", "Memory review settings saved.") :
      current.pending || rebindPending ? tr("设置已保存，请重载服务使其生效。", "Settings saved. Reload the service to apply them.") : tr("已保存，与当前运行配置一致。", "Saved. These settings are already active."));
    form.closest(".page").scrollTop = 0;
  } catch (error) {
    const output = form.querySelector(".inline-error");
    output.textContent = error.message;
    output.scrollIntoView({ block: "nearest" });
    toast(error.message);
    return;
  } finally {
    saving = false;
    form.inert = false;
  }
  redrawSettings();
}
async function applySettings() {
  if (!current || !(current.pending || rebindPending) || applying || saving || scheduleBusy) return;
  const unsaved = Object.keys(sections).filter(dirty);
  if (unsaved.length) return toast(tr("请先保存或放弃改动 · ", "Save or discard changes first · ") + unsaved.map(s => pages[s]).join("、"));
  applying = true;
  ++settingsRequest;
  redrawSettings();
  try {
    await postSettings("/api/apply", {});
    for (let retry = 0; retry < 30; ++retry) {
      await new Promise(resolve => setTimeout(resolve, 400));
      try { current = await json("/api/settings"); } catch { continue; }
      if (current.error) throw new Error(errorText(current.error));
      if (!current.pending) return location.reload();
    }
    throw new Error(tr("重载尚未完成，请稍后刷新页面确认。", "Reload still in progress. Refresh the page shortly."));
  } catch (error) {
    applying = false;
    toast(error.message);
    redrawSettings();
  }
}
const reviewPanel = memoryReviewPanel({ div, el, button, icon, link, badge, postSettings, refresh });
function updateMemoryReview() {
  reviewPanel.update(data.memoryReview, dirty("recall"), !!activeRuntime()?.startsWith("fake-"));
}
function renderSettings(section = page) {
  const root = $(settingRoots[section]);
  if (root.firstChild) {
    if (section === "channels") root.querySelector(".im-connections")?.updateStatus(data);
    if (section === "recall" && current) updateMemoryReview();
    return;
  }
  if (!current || loadError) {
    root.append(settingsNotice() || hint(tr("正在读取设置…", "Loading settings…")));
    return;
  }
  const form = el("form", "edit-form");
  form.dataset.section = section;
  if (section === "prompts") form.dataset.prompt = club.role === "pa" ? "paPrompt" : "shadowPrompt";
  form.autocomplete = "off";
  form.onsubmit = saveSettings;
  const renderer = { settings: paEditor, prompts: () => promptEditor({
    edits, current, el, div, icon, link, button, hint, updateFooter, only: club?.role,
    runtime: club?.role === "pa" ? paFields() : shadowField(),
  }), channels: () => channelEditor({
    edits, current, data, el, div, button, badge, link, hint, icon, field, heading, settingsNote, updateFooter, postSettings, toast,
    rebind() {
      rebindPending = true;
      if (current.pending || Object.keys(sections).some(dirty) || saving || scheduleBusy) redrawSettings();
      else void applySettings();
    },
  }), shadow: shadowEditor, recall: () => dailyMemoryEditor({
    edits, current, el, div, link, icon, heading, hint, settingsNote, updateFooter, reviewPanel,
    simulated: activeRuntime()?.startsWith("fake-"),
  }) }[section];
  const notice = settingsNotice();
  if (notice && !club) form.append(notice);
  const cancel = button("secondary", () => {
    if (form.dataset.prompt) copyRole(form.dataset.prompt, current.settings, edits);
    else copySection(section, current.settings, edits);
    redrawSettings();
  }, tr("放弃改动", "Discard changes"));
  const save = el("button", "primary", tr("保存设置", "Save settings"));
  form.append(...renderer().filter(Boolean), div("inline-error"), div("config-footer", hint(""), cancel, save));
  form.inert = applying;
  root.append(form);
  updateFooter();
}
const visibleEditor = () => $('[data-page]:not([hidden]).settings .edit-form, [data-page]:not([hidden]) .settings:not([hidden]) .edit-form');
function updateFooter() {
  const form = visibleEditor();
  if (!form) return;
  const section = form.dataset.section;
  if (section === "recall") updateMemoryReview();
  const key = form.dataset.prompt;
  const differs = values => roleFields(key).some(k => differsAt(values, current.settings, k));
  const touched = key ? differs(edits) : dirty(section);
  const pending = key ? differs(current.active)
    : (section === "channels" && rebindPending) || changed(section, current.settings, current.active);
  const label = touched ? tr("有尚未保存的改动", "Unsaved changes") : pending ? tr("此页设置已保存，等待重载", "Saved, awaiting reload") : tr("当前设置已生效", "Settings active");
  const note = form.querySelector(".config-footer .hint");
  note.textContent = label + " · " + profileLabel();
  form.querySelectorAll(".config-footer button").forEach(b => { b.disabled = !touched; });
  form.querySelector(".inline-error").textContent = "";
}
function field(model, key, title, options = {}) {
  const { placeholder = "", info, required, min, max, unit = 1, multiline, wide, pattern, choices, disabled, change } = options;
  const input = el(choices ? "select" : multiline ? "textarea" : "input");
  input.name = key;
  if (choices) {
    for (const [value, text] of Object.entries(choices)) input.add(new Option(text, value));
  } else if (min != null) {
    input.type = "number";
    input.min = String(min);
    input.step = String(1 / unit);
    if (max != null) input.max = String(max);
  }
  if (pattern) input.pattern = pattern;
  input.value = min == null ? model[key] : model[key] == null ? "" : model[key] / unit;
  input.placeholder = placeholder;
  input.required = required ?? min != null;
  input.disabled = !!disabled;
  input.oninput = () => {
    const prior = model[key];
    model[key] = min == null ? input.value : input.value === "" ? null : Math.round(input.valueAsNumber * unit);
    change?.(model[key], prior, input);
    updateFooter();
  };
  return el("label", "field" + (wide ? " wide-field" : ""), el("span", "", title), input, info && hint(info));
}
function toggle(model, key, title, info) {
  const input = el("input");
  input.type = "checkbox";
  input.name = key;
  input.checked = model[key];
  input.onchange = () => {
    model[key] = input.checked;
    updateFooter();
  };
  return el("label", "preference", div("grow", el("strong", "", title), hint(info)), input);
}
function heading(description, end) {
  return div("page-heading", el("p", "", description), end);
}
function settingsNote(...lines) {
  return div("settings-note", lines.filter(Boolean).map(line => el("p", "", line)));
}

const runtimeOptions = { deepseek: runtimes.deepseek, claude: runtimes.claude, codex: runtimes.codex };
function shadowField(pa = current.settings.pa) {
  const models = modelFields("shadow", edits.shadow, updateFooter);
  const picker = field(edits, "shadowRuntime", tr("影子运行时", "Shadow runtime"), {
    wide: true, choices: { inherit: tr("跟随主 Agent", "Use PA runtime"), ...runtimeOptions }, change: adjust,
    info: tr("当前使用 ", "Using ") + shadowRuntimeLabel() + tr("。影子有独立会话，与主 Agent 使用同一工作目录。", ". Shadow has its own session and shares the PA workspace."),
  });
  function adjust() {
    if (edits.shadowRuntime === "inherit") models.update(paRuntime(pa, current.paTemplate), pa);
    else models.update(edits.shadowRuntime);
  }
  const grid = div("form-grid", picker, models);
  grid.updateParent = () => { if (edits.shadowRuntime === "inherit") adjust(); };
  adjust();
  return grid;
}

function paFields(updateParent) {
  const template = current.paTemplate;
  const model = edits.pa;
  if (!template || !model) return [hint(tr("当前服务版本不支持主运行时编辑。", "This service version cannot change the PA runtime."))];
  const label = runtimes[template.runtime] || template.runtime;
  const choices = { inherit: tr("沿用启动模板 · ", "Use startup profile · ") + label };
  if (Object.hasOwn(runtimes, template.runtime)) {
    Object.assign(choices, runtimeOptions);
  }
  const enabled = key => ["deepseek", "claude", "codex"].includes(key === "inherit" ? template.runtime : key);
  const folder = directoryField({ el, div, icon, button, hint, current }, model, updateFooter);
  const models = modelFields("pa", model, () => {
    updateParent?.();
    updateFooter();
  });
  const adjust = () => {
    folder.update(!enabled(model.runtime));
    models.update(paRuntime(model, template));
  };
  adjust();
  const picker = field(model, "runtime", tr("主运行时", "PA runtime"), {
    choices, change() { adjust(); updateParent?.(); }, info: tr("选择沿用模板可保留启动配置中的账号和参数。", "Keep the startup profile to use its account and parameters."),
  });
  return div("form-grid", picker, folder, models);
}
function paEditor() {
  const shadow = shadowField(edits.pa);
  return [
    heading(tr("管理主 Agent 与影子的运行环境。也可以在 Club 点头像单独设置。", "Manage the PA and Shadow runtimes here or select an avatar in Pasa Club.")),
    div("sheet", row(icon("runtime"), el("h2", "", tr("主 Agent", "Primary agent")), badge(tr("当前 · ", "Active · ") + runtimeLabel(), "busy"),
      div("grow"), link("pa/settings", tr("编辑指令", "Edit instructions"), icon("arrow"))), paFields(shadow.updateParent)),
    div("sheet", row(icon("shadow"), el("h2", "", tr("影子", "Shadow")), div("grow"),
      link("shadow-agent/settings", tr("编辑指令", "Edit instructions"), icon("arrow"))), shadow),
    settingsNote(tr("请先在本机登录对应的运行时。切换后，新消息和授权的记忆会交给所选运行时处理，原模型的会话历史不会迁移。", "Sign in to the runtime on the host first. New messages and authorized memories go to the selected runtime. Existing conversations stay with their original provider."),
      tr("工作目录仅影响模型运行环境。任务库和记忆库仍使用当前配置，文件关注范围保持不变。", "The working directory applies to the runtime. Task storage, memory storage and file watches keep their own locations.")),
  ];
}
async function saveWorker(original, member, makeDefault) {
  if (saving || applying || scheduleBusy) throw new Error(tr("正在保存其他设置，请稍后重试。", "Other settings are being saved. Try again shortly."));
  const next = structuredClone(current.settings);
  const { workers } = next;
  const i = original ? workers.findIndex(w => w.id === original.id) : workers.length;
  if (original && JSON.stringify(workers[i]) !== JSON.stringify(original)) {
    throw new Error(tr("这位成员的配置已更新，请重新打开。", "This Worker changed. Reopen its settings."));
  }
  if (member && workers.some((w, n) => n !== i && w.id === member.id)) throw new Error(tr("此 ID 已被使用。", "That ID is already taken."));
  if (!member && workers.length <= 1) throw new Error(tr("请至少保留一位 Worker。", "Keep at least one Worker."));
  if (member) workers[i] = member;
  else workers.splice(i, 1);
  if (makeDefault || original?.id === next.defaultWorker) next.defaultWorker = member?.id ?? workers[0].id;
  saving = true;
  ++settingsRequest;
  try {
    const snapshot = await saveDraft(next);
    if (original) {
      const draft = edits.workers.find(w => w.id === original.id);
      if (draft) draft.instructions = original.instructions;
    }
    receiveSettings(snapshot);
  } finally { saving = false; }
  redrawSettings();
  const reviewChanged = member && original?.id === member.id && (original.memoryReview !== false) !== (member.memoryReview !== false)
    && current.active.workers.some(w => w.id === member.id && (w.memoryReview !== false) === (member.memoryReview !== false));
  if (reviewChanged) toast(current.pending
    ? tr("记忆整理开关已生效，其他待应用的设置仍需重载。", "Memory review preference applied. Reload to apply other pending settings.")
    : tr("记忆整理开关已生效。", "Memory review preference applied."));
  else toast(current.pending ? tr("已保存，重载后启用新配置。", "Saved. Reload to apply the new configuration.") : tr("成员配置已更新", "Worker settings updated"));
}
function shadowEditor() {
  const model = edits.shadow;
  const seconds = { min: 0, max: 2147483.647, unit: 1000 };
  return [
    heading(tr("让 Shadow 在后台核实问题、跟踪你明确选择的变化。", "Shadow checks facts in the background and tracks changes you choose."), controls(
      link("prompts/shadow", tr("编辑影子启动 Prompt", "Edit Shadow startup prompt"), icon("arrow")), link("goals", tr("管理关注目标", "Manage watches"), icon("arrow")))),
    div("sheet",
      toggle(model, "reactive", tr("观察与复核", "Observation & review"), tr("影子在独立会话中关注用户和定时消息、任务开始与 Worker 回报，模型调用可能产生费用。关闭后仍同步消息，暂停观察、回报复核和 PA 发起的异步核实。", "Shadow observes messages, schedules, task starts and Worker results in its own session. Model calls may incur charges. Turning this off pauses observation, review and verification. Shadow still receives copies of messages.")),
      toggle(model, "proactive", tr("主动关注", "File watches"), tr("按设定频率检查你选择的文件，只在关键词相关内容有变化时提醒。", "Check selected files on a schedule. Get alerts only for changes related to your keywords.")),
      toggle(model, "shareActivity", tr("向 PA 共享本机活动状态", "Share local activity with PA"), tr("仅共享已授权观察的运行时、状态和更新时间。观察来源需单独启用。", "Share the runtime, status and last update time for authorized sessions. Enable each source separately."))),
    div("sheet", el("h2", "", tr("时间与预算", "Timing & budget")),
      div("form-grid",
        field(model, "timeoutMs", tr("核实超时（秒）", "Verification timeout (seconds)"), { min: 1, max: 180, unit: 1000, info: tr("单次异步核实最长等待 1 至 180 秒。", "Allow 1–180 seconds for each background check.") }),
        field(model, "intervalMs", tr("自动检查间隔（秒）", "Check interval (seconds)"), { ...seconds, info: tr("最短 1 秒，设为 0 仅手动检查。", "Minimum 1 second. Set to 0 for manual checks only.") }),
        field(model, "cooldownMs", tr("重要更新冷却时间（秒）", "Alert cooldown (seconds)"), { ...seconds, info: tr("发现重要变化后，暂停读取该目标的时长。", "Pause checks for this target after an important change.") }),
        field(model, "dailyBudget", tr("每日研究预算（次 / 目标）", "Daily checks per target"), { min: 0, max: 1000, info: tr("按 UTC 日期重置。普通更新也计入，0 表示不生成新记录。", "Resets at midnight UTC. Routine changes count too. Set to 0 to skip new records.") }))),
    settingsNote(tr("开启主动关注后，在「关注与研究」中指定文件和关键词。影子心跳单独配置。", "After enabling watches, choose files and keywords in Watches & research. Configure heartbeats separately."),
      link("tasks/schedule", tr("管理定时任务和影子心跳", "Manage schedules & heartbeats"))),
  ];
}

setInterval(() => {
  if (document.hidden || !online) return;
  for (const clock of $$("section:not([hidden]) time[data-since]")) {
    clock.textContent = elapsed(Math.max(0, Date.now() - Number(clock.dataset.since)));
  }
}, 1000);
navigate();
loadSettings();
const stream = new EventSource("/api/events");
stream.onmessage = refresh;
stream.addEventListener("stopping", event => showStopping(event.data));
stream.addEventListener("signed-out", signedOut);
stream.onerror = () => { connection(false); drawPage(); if (stream.readyState === EventSource.CLOSED) refresh(); };
stream.onopen = refresh;
window.addEventListener("pageshow", e => { if (e.persisted && data.webAccess) refresh(); });
