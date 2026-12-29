import { t, locale } from "./i18n.js";
import { roleAvatar } from "./avatars.js";
import { channels, channelPeers } from "./channels.js";
import { clubRequest, clubPath, panePath, localPath, normalizedJobId, displayId, workerRef } from "./club-model.js";
import { avatarKey, portrait } from "./crew.js";
import { renderSchedules } from "./schedules.js";
import { createWebhooks, webhookInputs } from "./webhooks.js";

// Mounted once. Incremental state updates leave the editable controls in place.
function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat().filter(x => x !== false && x != null));
  return node;
}
const box = (cls, ...children) => el("div", cls, ...children);
const text = (cls, value) => el("span", cls, value);
const muted = value => text("pp-muted", value);
// Keep model output as text. Only recognize named HTTP(S) sources and simple emphasis.
export function replyText(value) {
  const bubble = el("p", "pp-bubble pp-text");
  const inline = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s()<>"']{1,2048})\)|\*\*([^*\n]{1,500})\*\*/g;
  let start = 0;
  for (const token of value.matchAll(inline)) {
    bubble.append(value.slice(start, token.index));
    if (token[3]) bubble.append(el("strong", "", token[3]));
    else if (URL.canParse(token[2])) {
      const source = el("a", "pp-source-link", token[1]);
      source.href = source.title = token[2];
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      bubble.append(source);
    } else bubble.append(token[0]);
    start = token.index + token[0].length;
  }
  bubble.append(value.slice(start));
  return bubble;
}
const fmt = new Intl.DateTimeFormat(locale, {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
const time = value => Number.isFinite(value) ? fmt.format(value) : "—";
function elapsed(ms) {
  if (!Number.isFinite(ms)) return "—";
  return ms < 1000 ? Number(ms.toFixed(2)) + " ms" : (ms / 1000).toFixed(2) + " s";
}
function action(label, fn, cls = "pp-link") {
  const button = el("button", cls, label);
  button.type = "button";
  button.onclick = fn;
  return button;
}
function options(name, labels, change) {
  const select = el("select", "pp-control");
  select.setAttribute("aria-label", name);
  select.add(new Option(name, ""));
  for (const [value, title] of Object.entries(labels)) select.add(new Option(title, value));
  select.onchange = change;
  return select;
}
function search(name, change) {
  const input = el("input", "pp-control pp-search");
  input.type = "search";
  input.placeholder = name;
  input.setAttribute("aria-label", name);
  input.oninput = change;
  return input;
}
function empty(title, detail) {
  return box("pp-empty", el("strong", "", title), muted(detail));
}
function sendOnEnter(input, form) {
  input.onkeydown = e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      form.requestSubmit();
    }
  };
}
export const outcomes = {
  done: t("已回报", "Reported"), partial: t("部分完成", "Partial"), blocked: t("遇到阻碍", "Blocked"), unconfirmed: t("结果待确认", "Unconfirmed"),
};

function jobOutcome(job) {
  const result = job.report?.outcome;
  return result === "unknown" ? "unconfirmed" : result;
}

// Execution and the user's goal are separate. Only a PA report can confirm an outcome.
export function jobProgress(job) {
  if (job.status !== "succeeded") return job.status;
  if (job.report && job.deliveredAt == null) return "ready";
  return jobOutcome(job) ?? job.status;
}

const statuses = {
  running: t("运行中", "Running"), queued: t("排队中", "Queued"), "waiting-input": t("等待输入", "Waiting for input"), interrupted: t("已中断", "Interrupted"),
  pending: t("核实中", "Verifying"), ready: t("待交付", "Ready to deliver"), sent: t("已发送", "Sent"), received: t("已接收", "Received"),
  succeeded: t("执行结束", "Run finished"), ...outcomes, completed: t("已完成", "Completed"), failed: t("失败", "Failed"), error: t("出错", "Error"), cancelled: t("已取消", "Cancelled"), unknown: t("未知", "Unknown"),
};
function status(value, label) {
  const tone = {
    running: "blue", pending: "blue", ready: "amber", "waiting-input": "amber", interrupted: "amber",
    done: "green", partial: "amber", blocked: "red", unconfirmed: "amber",
    completed: "green", sent: "green", failed: "red", error: "red",
  };
  return text("pp-status pp-" + (tone[value] || "grey"), label || statuses[value] || value || t("未知", "Unknown"));
}

const taskTypes = { job: t("后台任务", "Background tasks"), trigger: t("触发记录", "Triggers"), local: t("本地会话", "Local sessions"), check: t("异步核实", "Verification") };
const rowTypes = { job: t("后台任务", "Task"), trigger: t("触发记录", "Trigger"), local: t("本地会话", "Session"), check: t("异步核实", "Check") };
const unavailable = {
  approval: [t("待确认", "Approvals"), t("当前未接入确认插件。等待输入的本机会话可在「本地会话」中查看。", "No approval plugin is connected. See Local sessions for sessions waiting for input.")],
};
const priority = { running: 0, pending: 1, "waiting-input": 1, queued: 2, ready: 2, interrupted: 3 };

// A request may include several jobs and other actors. Only pair spans owned by this Worker.
export function workerToolCalls(traces, job) {
  const calls = new Map();
  for (const event of traces) {
    if (event.operation !== "tool" || event.actor !== "worker" || event.jobId !== job.id
        || (job.traceId && event.traceId !== job.traceId)) continue;
    const call = calls.get(event.spanId);
    calls.set(event.spanId, {
      name: call?.name ?? event.toolName,
      at: call?.at ?? event.occurredAt,
      phase: event.phase,
      durationMs: event.durationMs,
    });
  }
  return [...calls.values()];
}

function toolList(calls) {
  if (!calls.length) return box("pp-tools", muted(t("未记录 Worker 工具调用", "No Worker tool calls recorded")));
  return box("pp-tools", el("h3", "", t("Worker 工具调用 ", "Worker tool calls "), muted(t(calls.length + " 次", "{0}", calls.length))),
    el("ol", "pp-tool-list", calls.map(({ name, at, phase, durationMs }) => {
      const stamp = Number.isFinite(at) ? time(at) + "." + String(at % 1000).padStart(3, "0") : t("时间未记录", "Time not recorded");
      return el("li", "pp-tool-call",
        name ? el("code", "", name) : muted(t("名称未记录", "Name not recorded")),
        status(phase === "started" ? "running" : phase, phase === "observed" ? t("已记录", "Recorded") : undefined),
        el("time", "pp-time", stamp), text("pp-time", elapsed(durationMs)));
    })));
}

// The trigger and any Worker jobs it produced have separate owners in Club.
export function taskTarget({ type, source, local }, tab) {
  if (type === "local" && local) return localPath(source.runtime, source.sessionId, tab);
  if (type === "job" && source.workerId) return clubPath(source.workerId, source.id, tab);
  if (type === "local" || !source.traceId) return;
  const shadow = type === "check" || source.actor === "shadow";
  return panePath(shadow ? "shadow" : "pa", "trace") + "/" + encodeURIComponent(source.traceId);
}

export function taskRows(ctx) {
  const { jobs = [], checks = [], activities = [] } = ctx.data;
  const runtimes = new Map();
  const scheduled = new Set();
  const members = new Map((ctx.current?.active?.workers || []).map(w => [w.id, w.name]));
  const span = e => JSON.stringify([e.traceId, e.spanId]);
  const inputs = new Map((ctx.data.paInputs ?? []).filter(m => m.kind === "schedule").map(m => [span(m), m.name]));
  const hooks = webhookInputs(ctx.data, ctx.traces);
  const triggers = new Map();
  for (const e of ctx.traces) {
    const pa = e.actor === "pa" && e.operation === "schedule";
    if (pa) scheduled.add(e.traceId);
    // A Shadow wake can also come from a manual local session. Never guess a rule ID.
    const hook = e.plugin === "webhook" && e.operation === "message" && hooks.get(e.spanId);
    if (!e.parentSpanId && (hook || pa || (e.actor === "shadow" && e.operation === "shadow.wake"))) {
      const key = span(e);
      const name = inputs.get(key);
      const status = e.phase === "started" ? "running" : e.phase;
      const createdAt = triggers.get(key)?.source.createdAt ?? e.occurredAt;
      triggers.set(key, {
        type: "trigger", id: e.spanId, title: hook ? hook.title : pa ? (name ? t("定时任务 · ", "Schedule · ") + name : t("PA 定时任务", "PA schedules")) : t("影子唤醒", "Shadow wake-up"),
        owner: pa || hook ? "PA" : t("影子", "Shadow"), runtime: e.runtime, stamp: e.occurredAt, trace: { traceId: e.traceId },
        source: { actor: hook ? "pa" : e.actor, traceId: e.traceId, status, createdAt, durationMs: e.durationMs, channel: hook ? "webhook" : pa ? "schedule" : "shadow" },
      });
    }
    if (e.jobId && e.runtime && e.actor === "worker" && (e.operation === "runtime.turn" || !runtimes.has(e.jobId))) {
      runtimes.set(e.jobId, e.runtime);
    }
  }
  // "pasa" activities mirror the authoritative jobs. Only observed external sessions add rows.
  const rows = [
    ...triggers.values(),
    ...jobs.map(job => ({
      type: "job", id: job.id, title: job.goal, owner: members.get(job.workerId) || workerRef(job.workerId, ctx.data) || t("未记录", "Not recorded"), source: job,
      stamp: job.updatedAt, runtime: runtimes.get(job.id) ?? job.runtimeOverride, scheduled: scheduled.has(job.traceId),
      trace: job.traceId ? { traceId: job.traceId } : { jobId: job.id },
    })),
    ...activities.filter(a => a.origin === "external").map(session => ({
      local: ctx.data.observation?.some(o => o.runtime === session.runtime && o.enabled),
      type: "local", id: session.sessionId, title: session.summary || session.workspace || t("未提供摘要", "No summary provided"),
      owner: session.runtime, source: session, stamp: session.updatedAt, runtime: session.runtime,
      trace: { runtime: session.runtime, sessionId: session.sessionId },
    })),
    ...checks.map(check => ({
      type: "check", id: check.id, title: check.question, owner: "Shadow", source: check,
      stamp: check.createdAt, trace: check.traceId && { traceId: check.traceId },
    })),
  ];
  for (const item of rows) {
    item.key = JSON.stringify([item.type, item.source.runtime, item.source.machine, item.id, item.source.traceId]);
    const job = item.source;
    item.progress = item.type === "job" ? jobProgress(job) : job.status;
    item.rank = priority[item.progress] ?? 4;
  }
  return rows.sort((a, b) => a.rank - b.rank || (b.stamp || 0) - (a.stamp || 0));
}
function taskOwner(item, ctx, showRuntime = false) {
  if (item.type !== "job") return item.owner;
  const team = ctx.current?.active?.workers || [];
  const index = team.findIndex(member => member.id === item.source.workerId);
  const avatar = index >= 0 && text("pp-task-avatar", portrait(team[index], index));
  if (avatar) avatar.setAttribute("aria-hidden", "true");
  const name = text("pp-task-name", item.owner);
  name.title = item.owner;
  return el("span", "pp-task-owner", avatar, el("span", "pp-task-identity", name,
    showRuntime && item.runtime && text("pp-subline", item.runtime)));
}

function taskDetails(item, ctx) {
  const { type, source: s } = item;
  const fields = type === "local" ? [
    [t("工作区", "Workspace"), s.workspace], [t("机器", "Machine"), s.machine], [t("会话 ID", "Session ID"), s.sessionId], [t("启动实例", "Instance"), s.instanceId],
    [t("更新时间", "Updated"), time(s.updatedAt)], [t("访问权限", "Access"), t("仅观察，无法接管或操作此会话", "Observation only. You cannot control this session.")],
  ] : type === "check" ? [
    [t("核实编号", "Check ID"), s.id], [t("发起时间", "Started"), time(s.createdAt)], [t("轨迹 ID", "Trace ID"), s.traceId],
  ] : type === "trigger" ? [
    [t("发起时间", "Started"), time(s.createdAt)], [t("耗时", "Duration"), elapsed(s.durationMs)], [t("执行角色", "Actor"), item.owner],
    [t("运行时", "Runtime"), item.runtime], [t("轨迹 ID", "Trace ID"), s.traceId],
  ] : [
    [t("任务编号", "Task ID"), s.id], [t("执行成员", "Assigned to"), taskOwner(item, ctx)], [t("运行时", "Runtime"), item.runtime], [t("会话 ID", "Session ID"), s.sessionId],
    [t("执行状态", "Run status"), statuses[s.status]], [t("PA 判断", "PA assessment"), jobOutcome(s) === "done" ? t("已完成", "Completed") : outcomes[jobOutcome(s)] || t("暂无回报", "No report yet")],
    [t("创建时间", "Created"), time(s.createdAt)], [t("更新时间", "Updated"), time(s.updatedAt)], [s.report?.quiet ? t("静默记录时间", "Logged silently") : t("交付时间", "Delivered"), time(s.deliveredAt)], [t("轨迹 ID", "Trace ID"), s.traceId],
  ];
  const contents = box("pp-detail",
    el("h3", "", type === "job" ? t("任务内容", "Task") : type === "check" ? t("核实问题", "Question to verify") : type === "trigger" ? t("触发记录", "Trigger") : t("授权摘要", "Authorized summary")),
    el("p", "pp-text", type === "local" ? s.summary || t("来源未提供摘要", "The source did not provide a summary.") : item.title),
    type === "job" && s.report?.text && box("pp-report", el("h3", "", s.report.quiet ? t("PA 回报 · 静默，未通知", "PA report · No notification") : t("PA 回报", "PA report")),
      el("p", "pp-text", s.report.text)),
    taskTarget(item) && Object.assign(el("a", "pp-link", icon("chat"), t("在 Pasa Club 查看会话", "Open session in Pasa Club")),
      { href: "#" + taskTarget(item) }),
    item.trace && action(t("技术事件", "Technical events"), () => ctx.technical(item.trace), "pp-link pp-technical"),
    type === "job" && toolList(workerToolCalls(ctx.traces, s)),
    el("dl", "", fields.flatMap(([key, value]) => [el("dt", "", key), el("dd", "", value ?? "—")])),
    s.output != null && (type === "job"
      ? el("details", "pp-worker-output", el("summary", "", t("Worker 原文", "Original Worker response")), el("p", "pp-output pp-text", s.output))
      : [el("h3", "", t("任务结果", "Result")), el("p", "pp-output pp-text", s.output)]));
  const cell = el("td", "", contents);
  cell.colSpan = 6;
  return el("tr", "pp-detail-row", cell);
}

function createTasks() {
  let ctx;
  let rows = [];
  let revision;
  let route;
  let traceCount = 0;
  let type = "";
  let expanded;
  let page = 1;
  const pageSize = 20;
  const total = muted("");
  const tabs = box("pp-tabs");
  tabs.setAttribute("aria-label", t("任务类型", "Task type"));
  const picker = el("select", "pp-control pp-type-picker");
  picker.setAttribute("aria-label", t("任务类型", "Task type"));
  picker.onchange = () => { type = picker.value; filter(); };
  const filters = search(t("搜索任务、编号、运行时或工作区", "Search tasks, IDs, runtimes or workspaces"), filter);
  const state = options(t("全部状态", "All statuses"), Object.fromEntries(Object.entries(statuses).filter(([k]) => k !== "received")), filter);
  const worker = options(t("全部 Worker", "All Workers"), {}, filter);
  const sources = { ...channels, webhook: "Webhook", schedule: t("定时任务", "Scheduled task"), local: t("本机观察", "Local observer"), shadow: "Shadow", unknown: t("未记录", "No source") };
  const sourceFilter = options(t("全部来源", "All sources"), sources, filter);
  const reset = action(t("重置", "Reset"), () => {
    filters.value = state.value = worker.value = sourceFilter.value = type = "";
    filter();
  });
  const toolbar = box("pp-toolbar", filters, worker, state, sourceFilter, reset);
  const body = el("tbody");
  const head = el("thead", "", el("tr", "", [t("任务 / 会话", "Task / session"), t("类型", "Type"), t("执行方", "Assigned to"), t("状态", "Status"), t("最近时间", "Latest"), t("操作", "Actions")].map(h => el("th", "", h))));
  const table = el("table", "pp-table", head, body);
  table.setAttribute("aria-label", t("任务与会话", "Tasks and sessions"));
  const alternate = box("pp-alternate");
  const pages = box("pp-pagination");
  const form = el("form", "pp-assignment");
  const goal = el("textarea", "pp-control");
  goal.rows = 2;
  goal.placeholder = t("告诉主 Agent 你想完成什么，或希望哪位成员接手", "Tell PA what you need and who you’d like to handle it");
  goal.setAttribute("aria-label", t("任务内容", "Task"));
  const submit = el("button", "pp-primary", t("交给主 Agent", "Send to PA"));
  submit.disabled = true;
  let sending = false;
  const checkGoal = () => { submit.disabled = sending || !goal.value.trim(); };
  goal.oninput = checkGoal;
  const open = action(t("委托任务", "Delegate"), () => {
    form.hidden = !form.hidden;
    open.setAttribute("aria-expanded", String(!form.hidden));
    if (!form.hidden) goal.focus();
  }, "pp-secondary");
  open.prepend(icon("add"));
  open.setAttribute("aria-expanded", "false");
  const assignee = options(t("由主 Agent 选择", "Let PA choose"), {}, () => {});
  form.append(goal, assignee, submit, action(t("收起", "Collapse"), () => open.click()));
  form.hidden = true;
  form.onsubmit = async event => {
    event.preventDefault();
    const value = goal.value.trim();
    if (!value || submit.disabled) return;
    const from = location.hash;
    sending = true;
    checkGoal();
    submit.textContent = t("提交中…", "Sending…");
    try {
      const choice = assignee.value ? "--worker " + assignee.value + " " : "";
      if (await ctx.send("/job " + choice + (value.startsWith("--") ? "-- " : "") + value)) {
        if (goal.value.trim() === value) {
          goal.value = "";
          form.hidden = true;
          open.setAttribute("aria-expanded", "false");
          // Acceptance puts a message in PA's inbox. PA may clarify instead of assigning a job.
          if (location.hash === from) ctx.openChat();
        }
      }
    } finally {
      sending = false;
      checkGoal();
      submit.textContent = t("交给主 Agent", "Send to PA");
    }
  };
  sendOnEnter(goal, form);
  const plans = box("pp-plans");
  const records = box("pp-surface", tabs, picker, toolbar, table, alternate, pages);
  const planTab = Object.assign(el("a", "", icon("tune"), t("任务设置", "Schedules")), { href: "#tasks" });
  const hookTab = Object.assign(el("a", "", icon("plugins"), "Webhook"), { href: "#tasks/webhook" });
  let hooks;
  const recordTab = Object.assign(el("a", "", icon("list"), t("运行记录", "Run history")), { href: "#tasks/list" });
  const nav = el("nav", "pp-task-nav", planTab, hookTab, recordTab);
  nav.setAttribute("aria-label", t("任务中心", "Tasks"));
  const panel = box("pp-panel pp-tasks",
    box("pp-title", el("h1", "", t("任务中心", "Tasks")), nav, total, box("pp-spacer"), open),
    form, plans, records);

  const types = { "": t("全部", "All"), ...taskTypes,
    ...Object.fromEntries(Object.entries(unavailable).map(([key, value]) => [key, value[0]])) };
  for (const [value, name] of Object.entries(types)) {
    const button = action([name, text("pp-num", "")], () => { type = value; filter(); }, "pp-tab");
    button.dataset.type = value;
    tabs.append(button);
    picker.add(new Option(name, value));
  }
  function filter() {
    page = 1;
    expanded = undefined;
    paint();
  }
  const origin = item => item.type === "local" ? "local" : item.type === "check" ? "shadow"
    : item.scheduled ? "schedule" : item.source.externalSource?.kind === "webhook" ? "webhook" : item.source.channel || "unknown";
  function command(label, value) {
    return action(label, async event => {
      const b = event.currentTarget;
      b.disabled = true;
      try { await ctx.send(value); } finally { b.disabled = false; }
    }, "pp-link" + (value.startsWith("/resume") ? "" : " pp-cancel"));
  }
  function renderRow(item) {
    const { source, title, id, key } = item;
    const details = expanded === key;
    const ops = box("pp-ops");
    const toggle = () => { expanded = details ? undefined : key; paint(); };
    const target = taskTarget(item);
    const subject = target ? Object.assign(el("a", "pp-subject", title), { href: "#" + target })
      : action(title, item.trace ? () => ctx.technical(item.trace) : toggle, "pp-subject");
    subject.title = target ? t("在 Club 打开 · ", "Open in Club · ") + title : title;
    const detail = action(details ? t("收起", "Collapse") : t("详情", "Details"), toggle);
    detail.setAttribute("aria-expanded", String(details));
    ops.append(detail);
    if (target) ops.append(Object.assign(el("a", "pp-link", t("轨迹", "Trace")), { href: "#" + taskTarget(item, "trace") }));
    else if (item.trace) ops.append(action(t("轨迹", "Trace"), () => ctx.technical(item.trace)));
    if (item.type === "job") {
      if (source.status === "interrupted") ops.append(command(t("恢复", "Resume"), "/resume " + id));
      if (["running", "queued", "interrupted"].includes(source.status)) ops.append(command(t("取消", "Cancel"), "/cancel " + id));
    }
    if (item.type === "check" && source.status === "pending") ops.append(command(t("取消核实", "Cancel check"), "/dismiss " + id));
    const stamp = el("time", "pp-time", time(item.stamp));
    stamp.title = item.type === "check" ? t("发起时间", "Started") : t("更新时间", "Updated");
    const identity = text("pp-subline", item.type === "job" ? displayId(id) : id);
    identity.title = id;
    const label = item.type === "trigger" && item.progress === "completed" ? t("已处理", "Handled")
      : source.report?.quiet && item.progress === "done" ? t("静默完成", "Completed silently") : undefined;
    const row = el("tr", "pp-record" + (details ? " pp-open" : ""),
      el("td", "", subject, identity),
      el("td", "", rowTypes[item.type], text("pp-subline", item.type === "local" ? t("仅观察", "Read only") : sources[origin(item)])),
      el("td", "", taskOwner(item, ctx, true)),
      el("td", "", status(item.progress, label)),
      el("td", "", stamp), el("td", "", ops));
    if (item.type === "job") row.dataset.jobId = id;
    row.dataset.identity = key;
    return details ? [row, taskDetails(item, ctx)] : [row];
  }
  const prev = action(t("上一页", "Previous"), () => { expanded = undefined; page--; paint(); }, "pp-secondary");
  const next = action(t("下一页", "Next"), () => { expanded = undefined; page++; paint(); }, "pp-secondary");
  const number = muted("");
  const count = muted("");
  pages.append(count, box("pp-spacer"), prev, number, next);
  function paint() {
    const query = filters.value.trim().toLowerCase();
    const exactJob = normalizedJobId(query);
    total.textContent = "";
    picker.value = type;
    for (const [index, b] of Array.from(tabs.children).entries()) {
      const key = b.dataset.type;
      b.setAttribute("aria-pressed", String(key === type));
      const n = key ? rows.filter(item => item.type === key).length : rows.length;
      b.lastChild.textContent = unavailable[key] ? "" : n;
      b.lastChild.hidden = !!unavailable[key];
      picker.options[index].text = types[key] + (unavailable[key] ? "" : " · " + n);
      if (unavailable[key]) b.title = unavailable[key][1];
    }
    const closed = unavailable[type];
    const matches = rows.filter(item => {
      const s = item.source;
      return (!type || type === item.type) && (!state.value || state.value === item.progress) &&
        (!worker.value || worker.value === s.workerId) && (!sourceFilter.value || sourceFilter.value === origin(item)) &&
        (exactJob ? item.type === "job" && item.id === exactJob : !query || [item.id, item.owner, item.runtime, item.title, s.workerId, s.machine, s.workspace, s.sessionId, s.traceId]
          .join(" ").toLowerCase().includes(query));
    });
    const last = Math.max(1, Math.ceil(matches.length / pageSize));
    const running = matches.filter(item => item.progress === "running").length;
    const queued = matches.filter(item => item.progress === "queued").length;
    total.textContent = [running && running + t(" 项运行中", " running"), queued && queued + t(" 项排队", " queued")].filter(Boolean).join(" · ");
    total.hidden = !total.textContent;
    const positionOfDetail = matches.findIndex(item => item.key === expanded);
    page = positionOfDetail >= 0 ? Math.floor(positionOfDetail / pageSize) + 1 : Math.min(page, last);
    toolbar.hidden = !!closed;
    table.hidden = !!closed;
    pages.hidden = !!closed || last <= 1;
    alternate.hidden = !closed && !!matches.length;
    if (closed) alternate.replaceChildren(empty(closed[0] + t("暂未开放", " unavailable"), closed[1]));
    else if (!matches.length) {
      const all = !query && !state.value && !type && !worker.value && !sourceFilter.value;
      alternate.replaceChildren(empty(all ? t("暂无任务", "No tasks yet") : t("暂无匹配记录", "No matching records"), all ?
        t("把任务交给主 Agent，或接入授权观察的本机会话。", "Ask PA to delegate a task or enable observation for a local session.") : type === "local" && !query && !state.value && !worker.value && !sourceFilter.value ?
        ctx.link("observation", t("在本地观察中注册运行时 Hook", "Register runtime hooks in Local observation"), icon("arrow")) : t("调整任务类型、状态或搜索内容。", "Try another task type, status or search term.")));
    }
    const start = (page - 1) * pageSize;
    const focused = document.activeElement;
    const currentRow = body.contains(focused) ? focused.closest("tr") : null;
    const position = currentRow ? [...currentRow.querySelectorAll("a,button")].indexOf(focused) : -1;
    const rawOpen = body.querySelector(".pp-worker-output[open]") && body.querySelector(".pp-open")?.dataset.identity;
    const rawScroll = body.querySelector(".pp-worker-output .pp-output")?.scrollTop;
    body.replaceChildren(...matches.slice(start, start + pageSize).flatMap(renderRow));
    const raw = body.querySelector(".pp-worker-output");
    if (raw && rawOpen === expanded) {
      raw.open = true;
      raw.querySelector(".pp-output").scrollTop = rawScroll || 0;
    }
    if (position >= 0) {
      const row = [...body.rows].find(r => r.dataset.identity === currentRow.dataset.identity);
      const destination = row?.querySelectorAll("a,button")[position];
      if (destination && (position < 2 || destination.textContent === focused.textContent)) destination.focus({ preventScroll: true });
    }
    prev.hidden = next.hidden = number.hidden = last <= 1;
    prev.disabled = page === 1;
    next.disabled = page === last;
    number.textContent = `${page} / ${last}`;
    count.textContent = t(`共 ${matches.length} 项`, "{0} total", matches.length);
  }
  return { panel, hasDraft: () => !!goal.value.trim() || hooks?.hasDraft(), update(context) {
    const settingsChanged = ctx?.current !== context.current || ctx?.scheduleBusy !== context.scheduleBusy
      || ctx?.loadError !== context.loadError || JSON.stringify(ctx?.data.patrol) !== JSON.stringify(context.data.patrol);
    ctx = context;
    const changed = route !== location.hash;
    route = location.hash;
    const settings = ["#tasks", "#tasks/schedule", "#tasks/heartbeat"].includes(route);
    const webhook = route === "#tasks/webhook";
    plans.hidden = !settings;
    records.hidden = settings || webhook;
    total.hidden = records.hidden || !total.textContent;
    for (const tab of nav.children) tab.removeAttribute("aria-current");
    (settings ? planTab : webhook ? hookTab : recordTab).setAttribute("aria-current", "page");
    if (webhook && !hooks) {
      hooks = createWebhooks(ctx);
      panel.append(hooks.panel);
    }
    if (hooks) hooks.panel.hidden = !webhook;
    if (webhook) { hooks.refresh(); return; }
    if (ctx.assignTask) {
      if (form.hidden) open.click();
      else goal.focus();
    }
    const team = ctx.current?.active?.workers ?? [];
    function fillOptions(select, choices) {
      const selected = select.value;
      select.length = 1;
      for (const [id, name] of choices) select.add(new Option(name, id));
      if (choices.has(selected)) select.value = selected;
    }
    const members = new Map(team.map(w => [w.id, w.name]));
    if (settingsChanged || changed) fillOptions(assignee, members);
    if (settings) {
      if (settingsChanged || changed || ctx.taskId) renderSchedules(plans, ctx, route === "#tasks/heartbeat");
      return;
    }
    const nextRows = taskRows(ctx);
    const nextRevision = JSON.stringify([nextRows, team.map(w => [w.id, w.name])]);
    if (revision !== nextRevision || settingsChanged || changed || ctx.taskId) {
      rows = nextRows;
      revision = nextRevision;
      for (const item of rows) {
        const id = item.source.workerId;
        if (id && !members.has(id)) members.set(id, item.owner);
      }
      const workerId = ctx.taskId?.startsWith("worker/") && ctx.taskId.slice("worker/".length);
      // Settings can arrive after a deep link. Keep the filter even for an empty or retired member.
      const selected = workerId || worker.value;
      if (selected && !members.has(selected)) members.set(selected, selected);
      fillOptions(worker, members);
      if (workerId) {
        filters.value = state.value = sourceFilter.value = "";
        type = "job";
        worker.value = workerId;
        page = 1;
        expanded = undefined;
      } else if (ctx.taskId) {
        filters.value = state.value = worker.value = sourceFilter.value = "";
        type = ctx.taskId === "list" ? "" : "job";
        const interrupted = ctx.taskId === "interrupted";
        if (interrupted) state.value = "interrupted";
        page = 1;
        expanded = type === "job" ? rows.find(row => row.type === "job" && row.id === ctx.taskId)?.key : undefined;
        if (!interrupted && type === "job" && !expanded) ctx.toast(t("找不到对应的任务记录。", "Task record not found."));
      }
      paint();
      if (ctx.taskId && expanded) requestAnimationFrame(() => {
        const selected = body.querySelector(".pp-open .pp-subject");
        selected?.focus({ preventScroll: true });
        selected?.scrollIntoView({ block: "center" });
      });
    } else if (expanded && ctx.traces.length !== traceCount) {
      // A tool call can arrive without changing the job row. Leave Worker output and selection intact.
      const job = rows.find(r => r.key === expanded && r.type === "job")?.source;
      if (job && ctx.traces.slice(traceCount).some(e => e.jobId === job.id && e.actor === "worker" && e.operation === "tool")) {
        body.querySelector(".pp-tools")?.replaceWith(toolList(workerToolCalls(ctx.traces, job)));
      }
    }
    traceCount = ctx.traces.length;
  } };
}

const names = { user: t("你", "You"), pa: "Pasa", worker: "Worker", shadow: "Shadow" };
function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.setAttribute("aria-hidden", "true");
  if (id === "settings") {
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    path.setAttribute("d", "M3 7h18M6 12h12m-9 5h6");
    svg.append(path);
    return svg;
  }
  use.setAttribute("href", "#i-" + id);
  svg.append(use);
  return svg;
}
export function firstAssignment(member) {
  const { id, name } = member;
  return id === "reviewer"
    ? t(`请派「${name}」在后台审阅这条示例公告：“周一卖了 12 张票，周二卖了 8 张，一共卖了 25 张。”请把修正后的公告和原因告诉我。`,
      "Have {0} review this sample announcement in the background. “We sold 12 tickets on Monday and 8 on Tuesday, for a total of 25.” Please send me the corrected announcement and explain the mistake.", name)
    : t(`请给「${name}」派一个后台任务。根据这位搭档的专长，选一个简单例子，使用虚构材料完成，告诉我结果。无需联网或修改文件。`,
      "Give {0} a background task. Pick a small example in this Worker’s specialty, use fictional material and report the result. No network or file changes.", name);
}

function guide(panel, step, workers, fill, alreadyIntroduced, first, assigned) {
  const shadow = step === "shadow";
  const title = first ? t(`试着给「${first.name}」派活`, "Try a task with {0}", first.name)
    : shadow ? t("让影子帮你留意进展", "Let Shadow watch for changes") : step === "worker" ? t("还想请哪位搭档加入？", "Who else would you like to add?") : t("认识你的 Worker", "Meet your Workers");
  const names = workers.slice(0, 3).map(w => t(`「${w.name}」`, "{0}", w.name)).join(t("、", ", "));
  const team = !names ? "" : workers.length > 3
    ? t(`${names}等 ${workers.length} 名成员可以在后台接手任务。`, "{0} and {1} more can handle background tasks. ", names, workers.length - 3)
    : t(`${names}可以在后台接手任务。`, "{0} can handle background tasks. ", names);
  const note = first ? t("发出示例后，你可以继续聊天。搭档做完，我会把结果带回来。", "Send a sample and keep chatting. I’ll bring you the result when it’s ready.") : shadow
    ? t("想什么时候听到进展？你可以让影子在固定时间汇总正在运行的任务。", "When would you like updates? Shadow can summarize active tasks on a schedule.")
    : team + t("告诉我你还需要什么专长，我来添加新的 Worker。", "Tell me what expertise you need and I’ll add a Worker.");
  const example = (label, draft) => {
    const item = action(label, () => fill(draft), "pp-suggest");
    item.title = t("填入草稿 · ", "Fill draft · ") + draft;
    return item;
  };
  const suggestions = box("pp-intro-actions");
  if (first) {
    suggestions.append(example(t("试派第一个任务", "Try a first task"), firstAssignment(first)),
      example(t("了解影子提醒", "Explore Shadow alerts"), t("带我设置影子汇报", "Help me set up Shadow reports.")));
  } else if (shadow) {
    suggestions.append(example(t("上午汇总", "Morning summary"), t("请让影子每周一至周五 09:00 汇总正在运行的任务并提醒我。", "Ask Shadow to summarize my active tasks and notify me at 09:00 every weekday.")),
      example(t("每小时提醒", "Hourly updates"), t("请让影子每周一至周五 10:00 至 17:00 每隔 60 分钟汇报一次正在运行的任务。", "Have Shadow report on active tasks every hour from 10:00 to 17:00 on weekdays.")));
  } else {
    if (step === "welcome" && !workers.some(w => w.id === "reviewer")) suggestions.append(
      example(t("看看推荐配置", "Preview setup"), t("你推荐怎么配置？先介绍一下。", "What setup do you recommend? Show me before making changes.")));
    const [role, scope] = [
      [t("审稿人", "Reviewer"), t("检查文章的逻辑和措辞，给出具体修改建议", "check the logic and wording of articles and suggest specific edits")],
      [t("调研员", "Researcher"), t("核对多方资料，列出结论、依据和分歧", "compare multiple sources and list findings, evidence and disagreements")],
      [t("规划师", "Planner"), t("把目标拆成行动清单，标出先后顺序", "break goals into an ordered action list")],
    ].find(([name]) => !workers.some(w => w.name === name)) || [t("新搭档", "Teammate"), t("整理会议记录和待办事项", "organize meeting notes and follow-up tasks")];
    const recommended = step === "welcome" && !workers.some(w => w.id === "reviewer");
    suggestions.append(recommended
      ? example(t("添加审阅搭档", "Add Reviewer"), t("采用推荐配置，帮我创建审阅搭档。", "Apply the recommended setup and create the Reviewer Worker."))
      : example(t("添加" + role, "Add {0}", role), t(`请帮我添加一位叫「${role}」的 Worker，负责${scope}。`, "Add a Worker named “{0}” to {1}.", role, scope)));
    if (names) suggestions.append(example(t("介绍现有成员", "Meet the team"), t("请介绍一下我的 Worker 分别擅长什么，举个派活的例子。", "What does each Worker do best? Show me how you would assign a task.")));
    if (step === "welcome") suggestions.append(example(t("名字和语气", "Name and tone"), t("以后我叫你小帕。跟我说话轻松一点，先讲结论。", "I’ll call you Pip. Keep your tone casual and lead with the answer.")));
    else suggestions.append(example(t("了解影子提醒", "Explore Shadow alerts"), t("带我设置影子汇报", "Help me set up Shadow reports.")));
  }
  suggestions.append(action(shadow ? t("结束引导", "Finish setup") : t("跳过引导", "Skip setup"), () => fill(t("结束初次引导", "End initial setup.")), "pp-link pp-skip"));
  panel.dataset.step = step;
  panel.replaceChildren(el("summary", "", icon(shadow ? "clock" : "team"), el("strong", "", title),
    box("pp-spacer"), muted(t("点选后可编辑", "Edit before sending")), icon("down")));
  if (!alreadyIntroduced) panel.append(el("p", "", note));
  panel.append(suggestions);
  panel.open = !assigned;
}

function jobLink({ id, workerId, member, progress, avatar }) {
  if (!progress) return text("pp-muted", t("任务 ", "Task ") + id + t(" · 暂无记录", " · No record"));
  const link = el("a", "pp-job-link", avatar ? portrait({ avatar }) : icon("tasks"), el("code", "", id.replace(/^j(?=\d+$)/, "#")), text("pp-member", member),
    status(progress), icon("arrow"));
  link.href = workerId ? "#" + clubPath(workerId, id) : "#tasks/" + encodeURIComponent(id);
  link.dataset.jobId = id;
  link.title = t("查看任务 ", "View task ") + id + " · " + member;
  return link;
}

// Only the owner console gets this projection. One durable receipt is one row
// even when assessment, dispatch and release all wake the PA separately.
export function meshMessages(data) {
  const inputs = new Map((data.paInputs || []).filter(m => m.kind === "mesh" && m.mesh?.requestId && m.mesh.phase !== "release")
    .map(m => [m.mesh.requestId, m]));
  const jobs = new Map((data.jobs || []).filter(j => j.externalSource && j.externalSource.kind !== "webhook").map(j => [j.id, j]));
  return (data.meshInbox || []).map(item => {
    const id = item.requestId;
    const local = inputs.get(id);
    const job = jobs.get(item.jobId);
    const bound = job && job.traceId === item.traceId && job.externalSource.requestId === id &&
      job.externalSource.nodeId === item.nodeId;
    const matched = local?.traceId === item.traceId && local?.mesh?.type === (item.capability === "worker" ? "dispatch" : "consult");
    const body = item.goal || (matched && local.text) || (bound && job.goal);
    const released = item.status === "succeeded" && ["allow", "pa", "owner", "shared"].includes(item.releaseDecision);
    const answer = released && (bound ? job.report?.text : matched && local.mesh.reply);
    return { id, role: "mesh", channel: "mesh", peer: item.name, linkId: item.nodeId, at: item.receivedAt,
      text: body || "", traceId: item.traceId, jobIds: bound ? [job.id] : [], mesh: item,
      ...(answer && { answer }), status: ["rejected", "expired", "revoked", "failed"].includes(item.status) ? "failed" : "received" };
  });
}

function meshMessage(message, linked, inspect) {
  const item = message.mesh;
  const dispatch = item.capability === "worker";
  const kind = dispatch ? t("外部任务", "External task") : item.capability === "draft" ?
    t("外部文稿请求", "External draft request") : t("外部咨询", "External consultation");
  const access = { allow: t("直接受理", "Direct intake"), pa: t("PA 判断", "PA discretion"), owner: t("主人审批", "Owner approval") };
  const reply = { allow: t("直接回复", "Direct reply"), pa: t("PA 判断外发", "PA reviews reply"), owner: t("主人审核外发", "Owner reviews reply") };
  const stages = {
    reviewing: t("PA 评估中", "PA assessing"), running: t("处理中", "Processing"),
    pending: item.awaitingRelease ? t("回复待审核", "Reply awaiting review") : t("请求待审批", "Request awaiting approval"),
    succeeded: t("回复已放行", "Reply released"),
    rejected: item.releaseDecision === "rejected" ? t("回复未发送", "Reply withheld") : t("请求被拒绝", "Request declined"),
    revoked: t("已撤销", "Revoked"), expired: t("已过期", "Expired"),
  };
  const mode = item.status === "pending" ? "ready" : item.status === "succeeded" ? "done" :
    message.status === "failed" ? "failed" : item.status;
  const source = el("bdi", "", message.peer);
  source.title = item.nodeId;
  const meta = box("pp-message-meta", el("strong", "", source), text("pp-source", "Mesh"),
    text("pp-status pp-blue", kind), el("time", "", time(message.at)), status(mode, stages[item.status]));
  const permitted = { pa: t("PA 已放行", "Released by PA"), owner: t("主人已放行", "Released by owner"),
    allow: t("直接回复", "Direct reply"), shared: t("已核对共享原文", "Verified quote") };
  const scope = [access[item.accessMode], item.permission && (item.permission === "full" ? t("完整权限", "Full") : t("只读", "Read-only")),
    permitted[item.releaseDecision] || reply[item.replyMode]].filter(Boolean).join(" · ");
  const activity = el("a", "pp-link pp-inspect", item.status === "pending" ? t("去审核", "Review") : t("协作记录", "Activity"), icon("arrow"));
  activity.href = "#mesh/" + item.requestId;
  const body = box("pp-message-body", meta, box("pp-mesh-card",
    message.text ? el("p", "pp-text", message.text) : muted(t("仅保留来访摘要", "Only visit metadata is available")),
    message.answer && el("details", "pp-mesh-answer", el("summary", "", t("查看 PA 回复", "View PA reply")),
      el("p", "pp-text", message.answer)),
    box("pp-message-meta", scope && muted(scope), activity, item.authorizedBy &&
      action([icon("traces"), t("轨迹", "Trace")], () => inspect({ traceId: item.traceId }), "pp-link pp-inspect"))));
  if (linked.length) body.append(box("pp-job-links", linked.map(jobLink)));
  const row = el("article", "pp-message pp-mesh", box("pp-avatar", icon("mesh")), body);
  row.dataset.request = item.requestId;
  return row;
}

function createChat() {
  let ctx;
  let replaced;
  let submitting = false;
  let peerValues = "";
  let revision;
  let guideRevision;
  let messages = [];
  let jobs = new Map();
  const count = muted("");
  const channel = options(t("全部渠道", "All channels"), { ...channels, mesh: "Mesh", webhook: "Webhook" }, filter);
  const peer = options(t("全部对方", "All contacts"), {}, filter);
  const query = search(t("搜索消息、任务编号或轨迹 ID", "Search messages, task IDs or trace IDs"), filter);
  const failed = el("input");
  failed.type = "checkbox";
  failed.onchange = filter;
  const filters = box("pp-toolbar pp-filters", channel, peer, query, el("label", "", failed, t("仅看失败", "Failures only")), action(t("重置", "Reset"), reset));
  filters.hidden = true;
  const filterTitle = text("", t("筛选", "Filters"));
  const filterButton = action([icon("settings"), filterTitle], () => {
    filters.hidden = !filters.hidden;
    filterButton.setAttribute("aria-expanded", String(!filters.hidden));
    if (!filters.hidden) query.focus();
  }, "pp-secondary");
  filterButton.setAttribute("aria-expanded", "false");
  const log = box("pp-stream");
  log.setAttribute("role", "log");
  log.setAttribute("aria-label", t("各渠道对话", "Chat across channels"));
  const latest = action([icon("down"), t("回到最新", "Jump to latest")], () => {
    log.scrollTop = log.scrollHeight;
    latest.hidden = true;
  }, "pp-latest");
  const pinned = () => log.scrollHeight - log.clientHeight - log.scrollTop < 65;
  latest.hidden = true;
  log.onscroll = () => { latest.hidden = pinned(); };

  const input = el("textarea", "pp-input");
  input.rows = 2;
  input.id = "draft";
  input.placeholder = t("发消息给 Pasa，或输入 / 查看指令…", "Message Pasa or type / for commands…");
  input.setAttribute("aria-label", t("消息", "Message"));
  const send = el("button", "pp-send", icon("send"));
  send.setAttribute("aria-label", t("发送消息", "Send message"));
  send.title = t("发送消息", "Send message");
  send.disabled = true;
  const undo = action(t("恢复原草稿", "Restore draft"), () => {
    input.value = replaced || "";
    undo.hidden = true;
    updateInput();
    input.focus();
  });
  undo.hidden = true;
  const palette = box("pp-palette");
  palette.hidden = true;
  const commands = action([icon("slash"), t("快捷指令", "Commands")], () => showCommands(palette.hidden), "pp-shortcuts");
  commands.setAttribute("aria-expanded", "false");
  for (const [cmd, label] of [["/job ", t("委托主 Agent 安排任务", "Ask PA to delegate a task")], ["/watch ", t("关注文件", "Watch a file")], ["/remember ", t("保存记忆", "Save to memory")], ["/jobs", t("查看任务", "View tasks")], ["/mesh", t("查看 Mesh 待审批项", "Review Mesh requests")], ["/help", t("全部指令", "All commands")]]) {
    palette.append(action([el("code", "", cmd), label], () => fill(cmd), "pp-command"));
  }
  const info = text("pp-route", "");
  info.title = t("筛选只影响显示。这里提交的消息始终经由 Web 发送给当前 PA。", "Filters only change what you see. Messages here always go to the current PA via Web.");
  const form = el("form", "pp-composer", input, box("pp-actions", commands, palette, undo,
    box("pp-spacer"), info, text("pp-key", t("Shift + Enter 换行", "Shift + Enter for a new line")), send));
  const greeting = el("p");
  const intro = el("details", "pp-intro");
  intro.setAttribute("aria-label", t("初次引导", "Get started"));
  const emblem = box("pp-emblem");
  const welcome = box("pp-welcome", emblem,
    el("h2", "", t("你好，我是 ", "Hi, I’m "), text("pp-wordmark", "Pasa")), greeting);
  const starters = box("pp-starters", action([icon("worker"), t("委托任务", "Delegate")], () => fill("/job ")),
    action([icon("memory"), t("记住偏好", "Save a preference")], () => fill("/remember ")),
    action([icon("goals"), t("关注文件", "Watch a file")], () => fill("/watch ")));
  const footer = box("pp-dock", latest, form, starters);
  const panel = box("pp-panel pp-chat",
    box("pp-head", box("pp-title", el("h1", "", t("对话", "Chat")), count, box("pp-spacer"), filterButton,
      action([icon("tasks"), t("任务", "Tasks")], () => ctx.navigate("tasks"), "pp-secondary")), filters),
    box("pp-stage", welcome, intro, log, footer));

  function showCommands(show) {
    palette.hidden = !show;
    commands.setAttribute("aria-expanded", String(show));
  }
  function updateInput() {
    send.disabled = submitting || !input.value.trim();
  }
  input.oninput = () => {
    updateInput();
    showCommands(input.value === "/");
  };
  form.onkeydown = event => { if (event.key === "Escape") showCommands(false); };
  panel.addEventListener("pointerdown", event => {
    if (!palette.contains(event.target) && !commands.contains(event.target)) showCommands(false);
  });
  function fill(value) {
    if (input.value.trim() && input.value !== "/" && input.value !== value) {
      replaced = input.value;
      undo.hidden = false;
    }
    showCommands(false);
    input.value = value;
    updateInput();
    input.focus();
    input.setSelectionRange(value.length, value.length);
  }
  sendOnEnter(input, form);
  form.onsubmit = async e => {
    e.preventDefault();
    const value = input.value.trim();
    if (!value || submitting) return;
    submitting = true;
    showCommands(false);
    updateInput();
    try {
      if (await ctx.send(value)) {
        if (input.value.trim() === value) input.value = "";
        if (isFiltered()) ctx.toast(t("消息已从 Web 提交。当前筛选可能隐藏本轮对话。", "Message submitted via Web. Your filters may hide this turn."));
        else log.scrollTop = log.scrollHeight;
      }
    } finally {
      submitting = false;
      updateInput();
      if (panel.offsetHeight && (document.activeElement === document.body || form.contains(document.activeElement))) input.focus();
    }
  };
  function isFiltered() {
    return !!(channel.value || peer.value || query.value.trim() || failed.checked);
  }
  function reset() {
    query.value = channel.value = peer.value = "";
    failed.checked = false;
    filter();
  }
  function filter() {
    paint(true);
  }
  const messageKey = (message, id = message.id) => JSON.stringify([message.channel, message.linkId ?? message.peer, id]);
  const nodes = new Map();
  function messageItem(m, traceId, original, linked, ahead) {
    const user = m.role === "user";
    const remote = user && m.channel && m.channel !== "web";
    const name = remote ? m.peer || t("未提供姓名", "Name unavailable") : names[m.role] || m.role;
    const platform = channels[m.channel] || t("未知渠道", "Unknown channel");
    const kind = { webhook: "Webhook", schedule: t("定时任务", "Scheduled task"), startup: t("启动问候", "Startup greeting"), reminder: t("影子提醒", "Shadow alert") }[m.kind];
    const meta = box("pp-message-meta", el("strong", "", name),
      kind && text("pp-status pp-blue", kind),
      !m.quiet && text("pp-source", remote ? " · " + platform : platform + " · " + (m.peer || t("未提供", "Unavailable"))),
      m.isolated && text("pp-status pp-grey", t("独立上下文", "Isolated")),
      el("time", "", time(m.at)), m.quiet && text("pp-status pp-grey", t("静默 · 未通知", "Silent · No notification")),
      (!m.quiet || m.status === "failed") && status(m.status, m.status === "pending" ? user && ahead ? t(`前方还有 ${ahead} 条消息`, "{0} ahead", ahead) : t("处理中", "Processing") : null),
      (!user || m.durationMs != null) && muted(t("耗时 ", "Duration ") + elapsed(m.durationMs)));
    if (traceId) meta.append(action([icon("traces"), t("轨迹", "Trace")], () => ctx.inspect({ traceId }), "pp-link pp-inspect"));
    const content = box("pp-message-body", meta);
    if (original) {
      const reference = action(t("回复 · ", "In reply to · ") + original.text, () => {
        const key = messageKey(original);
        if (!nodes.has(key)) reset();
        const node = nodes.get(key)?.node;
        node?.scrollIntoView({ block: "center" });
        node?.animate?.([{ opacity: .42 }, { opacity: 1 }], 500);
      }, "pp-reference");
      reference.title = original.text;
      content.append(reference);
    }
    content.append(m.quiet && !m.text ? muted(t("本轮未返回正文", "No text returned this turn")) : m.status === "pending" && !m.text
      ? box("pp-thinking", t("Pasa 正在回复", "Pasa is replying"), text("", "…"))
      : m.role === "pa" && m.kind !== "system" && !m.text.includes("~~~") && !m.text.includes("`")
        ? replyText(m.text) : el("p", "pp-bubble pp-text", m.text));
    if (linked.length) content.append(box("pp-job-links", linked.map(jobLink)));
    if (m.suggestedReplies?.length) {
      content.append(box("pp-suggestions", m.suggestedReplies.map(reply => {
        const suggestion = action(reply.label, () => fill(reply.text), "pp-suggest");
        suggestion.title = t("填入草稿 · ", "Fill draft · ") + reply.text;
        return suggestion;
      })));
    }
    const avatar = !user && box("pp-avatar", m.avatar ? portrait(m) : icon(m.role));
    return el("article", "pp-message " + (user ? "pp-mine" : "pp-theirs"), avatar, content);
  }

  function paint(force = false) {
    const searchText = query.value.trim().toLowerCase();
    const exactJob = normalizedJobId(searchText);
    const matches = messages.filter(m => (!channel.value || channel.value === m.channel || channel.value === "webhook" && m.kind === "webhook") &&
      (!peer.value || peer.value === m.peer) && (!failed.checked || m.status === "failed") &&
      (exactJob ? m.jobIds?.includes(exactJob) : !searchText || m.text.toLowerCase().includes(searchText) || m.answer?.toLowerCase().includes(searchText) || m.traceId?.toLowerCase().includes(searchText)
        || m.jobIds?.some(id => id.toLowerCase().includes(searchText))));
    const welcomeMode = !messages.length && !isFiltered();
    if (welcomeMode) greeting.textContent = ctx.data.bootstrap !== true
      ? t("今天想聊点什么？有需要花时间的事，也可以交给我去做。", "What’s on your mind? I can also take on a longer task and get back to you.")
      : intro.dataset.step === "welcome" ? t("想叫我什么？喜欢我怎么跟你说话？也可以直接把手头的事交给我。", "What should I call myself, and how would you like me to speak? You can also give me a task right away.")
      : t("我们可以接着聊，也可以先做你手头的事。", "We can pick up where we left off, or start with what you need today.");
    panel.classList.toggle("pp-welcome-mode", welcomeMode);
    count.textContent = isFiltered() ? t(`${matches.length} / ${messages.length} 条`, "{0} / {1}", matches.length, messages.length)
      : t(`全部渠道 · ${messages.length} 条`, "All channels · {0}", messages.length);
    filterTitle.textContent = isFiltered() ? t("筛选中", "Filtering") : t("筛选", "Filters");
    filterButton.classList.toggle("pp-active", isFiltered());
    const stick = force || pinned();
    if (!matches.length) {
      nodes.clear();
      log.replaceChildren(empty(t("没有匹配的消息", "No matching messages"), action(t("重置筛选", "Reset filters"), reset)));
      latest.hidden = true;
      return;
    }
    // Count pending messages before filtering so search never changes the queue estimate.
    const waiting = messages.filter(m => m.status === "pending" && (m.role === "user" || !m.text));
    const positions = new Map(waiting.map((m, i) => [messageKey(m), i]));
    const sources = new Map(messages.map(m => [messageKey(m), m]));
    const shown = new Set(matches.map(m => messageKey(m)));
    for (const [key, cached] of nodes) {
      if (!shown.has(key)) { cached.node.remove(); nodes.delete(key); }
    }
    if (!nodes.size) log.replaceChildren();
    // Keep unchanged messages connected so selection, focus and the current scroll anchor survive append.
    let previous;
    for (const [index, m] of matches.entries()) {
      const key = messageKey(m);
      const traceId = m.traceId;
      const source = m.replyTo && sources.get(messageKey(m, m.replyTo));
      const original = source && source !== previous ? source : null;
      // A shared trace or a quoted ID does not establish ownership of a task.
      const linked = [...new Set(m.jobIds || [])].map(id => jobs.get(id) || { id });
      const ahead = positions.get(key);
      const fingerprint = JSON.stringify([m, traceId, original?.text, linked, ahead]);
      let item = nodes.get(key);
      if (item?.fingerprint !== fingerprint) {
        const node = m.role === "mesh" ? meshMessage(m, linked, ctx.inspect) : m.role === "webhook"
          ? el("article", "pp-message pp-mesh", box("pp-avatar", icon("plugins")), box("pp-message-body",
            box("pp-message-meta", el("strong", "", m.peer), text("pp-status pp-blue", t("Webhook 外部事件", "External webhook")),
              el("time", "", time(m.at)), action([icon("traces"), t("轨迹", "Trace")], () => ctx.inspect({ traceId }), "pp-link pp-inspect")),
            el("p", "pp-mesh-card pp-text", m.text)))
          : messageItem(m, traceId, original, linked, ahead);
        if (item?.node.isConnected) item.node.replaceWith(node);
        item = { fingerprint, node };
        nodes.set(key, item);
      }
      if (log.children[index] !== item.node) log.insertBefore(item.node, log.children[index] || null);
      previous = m;
    }
    if (stick) log.scrollTop = log.scrollHeight;
    latest.hidden = pinned();
  }

  return { panel, hasDraft: () => !!input.value.trim(), update(context) {
    ctx = context;
    if (ctx.draft) fill(ctx.draft);
    const aliases = channelPeers(ctx.current?.active);
    const webPeer = ctx.data.webAccess ? t("控制台", "Console") : t("本机", "Local");
    info.textContent = "Web · " + webPeer;
    const pa = roleAvatar(ctx.current?.active, "pa");
    if (emblem.firstChild?.dataset.avatar !== pa) emblem.replaceChildren(portrait({ avatar: pa }));
    messages = (ctx.data.messages || []).filter(m => m.role !== "worker").map(m => {
      const command = m.role === "user" && clubRequest(m.text);
      const alias = aliases.get(m.linkId);
      const peer = m.channel === "web" && m.peer === "本机" ? webPeer : alias?.startsWith(m.peer + " · ") ? alias : m.peer;
      const avatar = m.role === "pa" || m.role === "shadow" ? roleAvatar(ctx.current?.active, m.role) : undefined;
      return { ...m, avatar, peer, text: command ? command.text : m.text };
    });
    if (ctx.data.meshInbox?.length || ctx.data.paInputs?.some(m => m.kind === "webhook")) {
      messages.push(...meshMessages(ctx.data));
      for (const m of webhookInputs(ctx.data, ctx.traces).values()) {
        if (m.text) messages.push({ role: "webhook", id: m.spanId, text: m.text, at: m.at, peer: m.name || "Webhook",
          channel: "webhook", traceId: m.traceId, status: "received" });
      }
      messages.sort((a, b) => a.at - b.at);
    }
    const members = ctx.current?.active?.workers || [];
    const names = new Map(members.map(w => [w.id, w.name]));
    const faces = new Map(members.map((w, i) => [w.id, avatarKey(w, i)]));
    jobs = new Map((ctx.data.jobs || []).map(job => [job.id, {
      avatar: faces.get(job.workerId), workerId: job.workerId,
      id: job.id, member: names.get(job.workerId) || workerRef(job.workerId, ctx.data) || t("成员未记录", "Worker not recorded"), progress: jobProgress(job),
    }]));
    const step = ctx.data.bootstrapStep || "welcome";
    const member = members.find(w => w.id === ctx.data.bootstrapWorkerId);
    const assigned = !!member && [...jobs.values()].some(job => job.workerId === member.id);
    const alreadyIntroduced = !!ctx.data.bootstrapGreeting && messages.findLast(m => m.role === "pa")?.text.includes(ctx.data.bootstrapGreeting);
    const nextGuide = JSON.stringify([ctx.data.bootstrap, step, [...names], alreadyIntroduced, member?.id, assigned]);
    if (guideRevision !== nextGuide) {
      guideRevision = nextGuide;
      intro.hidden = ctx.data.bootstrap !== true;
      starters.hidden = !intro.hidden;
      panel.classList.toggle("pp-guiding", !intro.hidden);
      if (!intro.hidden) guide(intro, step, members, fill, alreadyIntroduced, !assigned && member, assigned);
    }
    const peers = [...new Set(messages.map(m => m.peer).filter(Boolean))];
    if (peer.value && !peers.includes(peer.value)) peers.push(peer.value);
    if (peerValues !== JSON.stringify(peers)) {
      const selected = peer.value;
      peerValues = JSON.stringify(peers);
      peer.replaceChildren(new Option(t("全部对方", "All contacts"), ""), ...peers.map(p => new Option(p, p)));
      peer.value = selected;
    }
    const next = JSON.stringify([messages, ctx.traces.length, nextGuide, [...jobs.values()]]);
    if (revision !== next) {
      revision = next;
      paint();
    }
    if (ctx.chatTarget) {
      if (isFiltered()) reset();
      const original = ctx.chatTarget;
      const target = original !== "latest" && messages.find(m => m.id === original.id
        && m.channel === original.channel && m.linkId === original.linkId && m.at === original.at);
      const node = target && nodes.get(messageKey(target))?.node;
      if (node) {
        node.scrollIntoView({ block: "center" });
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) node.animate?.([{ opacity: .42 }, { opacity: 1 }], 500);
      } else latest.click();
    }
  } };
}

let tasks, chat;
export const hasPanelDrafts = () => !!(tasks?.hasDraft() || chat?.hasDraft());
function mount(root, view, ctx) {
  if (view.panel.parentElement !== root) root.replaceChildren(view.panel);
  view.update(ctx);
}
export function renderTasks(root, ctx) {
  mount(root, tasks ??= createTasks(), ctx);
}
export function renderChat(root, ctx) {
  mount(root, chat ??= createChat(), ctx);
}
