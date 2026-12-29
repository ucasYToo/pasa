import { t, locale, errorText } from "./i18n.js";
import { channels as channel, channelDestinations, channelSummary } from "./channels.js";
import { attachTurn, turnPanel } from "./club-debug.js";
import { clubPath, localPath, localGroups, workerRef } from "./club-model.js";
import { webhookInputs } from "./webhooks.js";

const fmt = (at, date = false) => at == null ? t("未记录", "Not recorded") : new Date(at).toLocaleString(locale, {
  ...(date && { month: "2-digit", day: "2-digit" }), hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
const origin = id => channel[id] || t("未记录", "Not recorded");
const short = s => s ? s.replace(/\s+/g, " ").slice(0, 140) : t("无摘要", "No summary");
const stepCount = (zh, count) => count === 1 ? t(zh, "{0} step", count) : t(zh, "{0} steps", count);

function median(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

// Count each user turn once. Exclude job-only legacy roots and automatic follow-ups.
export function summarize(data, traces, now = Date.now()) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(now);
    day.setDate(day.getDate() + i - 6);
    day.setHours(0, 0, 0, 0);
    return { at: day.getTime(), label: (day.getMonth() + 1) + "/" + day.getDate(), turns: 0, jobs: 0 };
  });
  const today = days[6].at;
  const durations = [];
  const completed = new Set();
  const costs = { pa: null, worker: null };
  const turns = new Set();
  for (const e of traces) {
    if (e.occurredAt < days[0].at || e.occurredAt > now) continue;
    if (e.operation === "message" && !e.jobId) {
      if (e.phase === "started" && !turns.has(e.traceId)) {
        turns.add(e.traceId);
        days.findLast(d => d.at <= e.occurredAt).turns++;
      }
      if (e.phase === "completed" && e.occurredAt >= today && !completed.has(e.spanId)
          && Number.isFinite(e.durationMs)) {
        completed.add(e.spanId);
        durations.push(e.durationMs);
      }
    }
    if (e.operation === "model" && e.occurredAt >= today && Number.isFinite(e.usage?.costUSD)
        && Object.hasOwn(costs, e.actor)) {
      costs[e.actor] = (costs[e.actor] ?? 0) + e.usage.costUSD;
    }
  }
  let succeeded = 0;
  for (const job of data.jobs) {
    if (job.createdAt > now || job.createdAt < days[0].at) continue;
    days.findLast(d => d.at <= job.createdAt).jobs++;
    if (job.createdAt >= today && job.status === "succeeded") succeeded++;
  }
  return { days, today: days[6], succeeded, medianMs: median(durations), costs };
}

function table(ctx, headers, body, empty) {
  const { el, div } = ctx;
  const cell = el("td", "empty-cell", empty);
  cell.colSpan = headers.length;
  return div("table-scroll", el("table", "grid-table",
    el("thead", "", el("tr", "", headers.map(h => el("th", "", h)))),
    el("tbody", "", body.length ? body.map(cells => el("tr", "", cells.map(v => el("td", "", v)))) : el("tr", "", cell))));
}
function clipped(ctx, text) {
  const label = ctx.el("span", "summary-col", short(text));
  label.title = short(text);
  return label;
}

function track(ctx, criteria) {
  const inspect = ctx.route === "shadow-session"
    ? ({ traceId }) => ctx.navigate("shadow-session/" + encodeURIComponent(traceId))
    : criteria.jobId ? ctx.technical : ctx.inspect;
  const btn = ctx.button("link track", () => inspect(criteria), ctx.icon("traces"), t("轨迹", "Trace"));
  btn.title = t("查看运行轨迹", "View execution trace");
  return btn;
}
function timer(ctx, at) {
  const node = ctx.el("time", "", ctx.elapsed(Math.max(0, Date.now() - at)));
  node.dataset.since = at;
  return node;
}
export function activeJobsTable(ctx, jobs) {
  const { traces, status, el, current } = ctx;
  const byWorker = new Map(current?.active.workers.map(w => [w.id, w.name]));
  const rows = jobs.map(j => {
    const external = j.origin === "external";
    const events = external ? traces.filter(e => e.sessionId === j.sessionId && e.runtime === j.runtime)
      : traces.filter(e => e.jobId === j.id);
    const start = events.findLast(e => external ? e.operation === "turn.start"
      : e.phase === "started" && e.operation === "job.execute")?.occurredAt;
    const tools = events.filter(e => e.operation === "tool" && e.phase === "started").length;
    const ref = external ? { sessionId: j.sessionId, runtime: j.runtime } : { traceId: j.traceId, jobId: j.id };
    const source = external ? j.runtime + t(" · 本机", " · Local") : (byWorker.get(j.workerId) || workerRef(j.workerId, ctx.data) || t("未记录", "Not recorded"))
      + (j.channel ? " · " + origin(j.channel) : "");
    const id = external ? el("code", "task-ref", j.sessionId.slice(0, 8))
      : ctx.link(j.workerId ? clubPath(j.workerId, j.id) : "tasks/" + encodeURIComponent(j.id), el("code", "task-ref", j.id));
    id.title = external ? j.sessionId : t("查看任务 ", "View task ") + j.id;
    const spent = start && j.status === "running" ? timer(ctx, start) : "—";
    return [id, clipped(ctx, external ? j.summary || t("外部会话 · 只读", "External session · Read only") : j.goal), source, spent, tools || "—", status(j.status), track(ctx, ref)];
  });
  return table(ctx, [t("编号", "ID"), t("任务目标", "Goal"), t("Worker / 来源", "Worker / source"), t("运行耗时", "Elapsed"), t("工具数", "Tools"), t("状态", "Status"), t("查看", "View")], rows, t("当前没有运行或排队中的任务", "No running or queued tasks"));
}

function heading(ctx, name, target, action, count) {
  const { el, div, link, icon } = ctx;
  return div("block-title", el("h2", "", name), count != null && el("span", "count", count),
    div("grow"), target && link(target, action, icon("arrow")));
}

async function sessionAction(ctx, action) {
  if (!confirm(action === "new" ? t("开始新会话并取消旧会话待核实的请求？运行中的 Worker 不受影响。", "Start a new session and cancel pending checks in the old one? Running Workers will continue.") : t("中断当前主会话的回复？", "Interrupt the current PA reply?"))) return;
  try {
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }) });
    if (!r.ok) throw new Error((await r.json()).error || t("操作未完成", "Could not complete the action"));
    ctx.toast(action === "new" ? t("已切换到新会话", "New session started") : t("已请求中断", "Interruption requested"));
    await ctx.refresh();
  } catch (error) { ctx.toast(errorText(error.message)); }
}

function info(ctx, fields) {
  return ctx.div("console-card info-grid", fields.map(([key, value]) =>
    ctx.div("info-item", ctx.hint(key), ctx.el("strong", "", value ?? t("未记录", "Not recorded")))));
}

// Snapshot text is process-local. A changed rule must never stand in for its historical message.
const notice = { auto: t("按需通知", "As needed"), always: t("必须通知", "Always notify"), quiet: t("静默执行", "Silent") };
function paInputs(data, traces) {
  const bySpan = new Map((data.paInputs || []).map(m => [m.spanId, m]));
  const inputs = webhookInputs(data, traces);
  for (const e of traces) {
    if (e.actor !== "pa" || e.phase !== "started") continue;
    const scheduled = e.operation === "schedule";
    const verified = e.operation === "runtime.turn" && bySpan.get(e.spanId)?.kind === "brief";
    if (!scheduled && e.operation !== "shadow.brief" && !verified) continue;
    const kind = scheduled ? "schedule" : "brief";
    const m = bySpan.get(e.spanId);
    const source = m?.traceId === e.traceId && m.kind === kind ? m : undefined;
    const title = scheduled ? [t("定时消息", "Scheduled message"), source?.name, notice[source?.notification]].filter(Boolean).join(" · ") : verified ? t("影子核实", "Shadow verification") : t("影子提醒", "Shadow alert");
    inputs.set(e.spanId, { kind, title, text: source?.text, at: e.occurredAt, traceId: e.traceId, spanId: e.spanId });
  }
  return inputs;
}

// Group by host-issued trace IDs, never by proximity or text in a quoted instruction.
export function requests(data, traces = []) {
  const groups = new Map();
  function get(traceId) {
    if (!groups.has(traceId)) groups.set(traceId, { traceId, messages: [], jobs: [], inputs: [] });
    return groups.get(traceId);
  }
  for (const m of data.messages) {
    if (!m.traceId || m.role === "worker") continue;
    const group = get(m.traceId);
    group.messages.push(m);
    if (m.role === "user") group.user = m;
  }
  for (const job of data.jobs) if (job.traceId) get(job.traceId).jobs.push(job);
  for (const input of paInputs(data, traces).values()) get(input.traceId).inputs.push(input);
  const started = group => group.user?.at ?? group.inputs[0]?.at ?? group.jobs[0]?.createdAt ?? group.messages[0]?.at;
  return [...groups.values()].sort((a, b) => started(b) - started(a));
}

export function requestSteps({ messages, jobs, inputs = [] }) {
  const steps = [];
  const sent = new Set(), assigned = new Set();
  const retries = new Map(jobs.filter(j => j.retryOf).map(j => [j.retryOf, j.id]));
  function add(key, at, role, title, text, ids, order, extra = {}) {
    steps.push({ key, at, role, title, text, ids, order, ...extra });
  }
  for (const input of inputs) {
    add("input-" + input.spanId, input.at, input.kind === "brief" ? "shadow" : "job",
      input.title, input.text || t("正文未保留", "Message not retained"), [], 0);
  }
  for (const m of messages) {
    const ids = [...new Set((m.jobIds || []).map(id => m.kind === "retry" ? retries.get(id) ?? id : id))];
    const dispatch = m.kind === "dispatch" || m.kind === "retry" || (m.kind === "schedule" && ids.length > 0);
    const title = m.role === "user" ? t("用户消息", "User message") : m.role === "shadow" ? t("影子提醒", "Shadow alert")
      : m.kind === "report" ? t("PA 最终回复", "PA final reply") : m.kind === "retry" ? t("PA 回复 · 再次派发", "PA reply · Reassigned")
      : m.kind === "startup" ? t("PA 启动问候", "PA startup greeting") : m.kind === "reminder" ? t("PA 处理提醒", "PA handles an alert")
      : m.kind === "webhook" ? t("PA 处理 Webhook", "PA handles a webhook")
      : dispatch ? t("PA 回复 · 派发任务", "PA reply · Task assigned") : m.kind === "schedule" ? t("PA 处理定时任务", "PA handles a schedule") : t("PA 回复", "PA reply");
    if (dispatch) for (const id of ids) assigned.add(id);
    if (m.kind === "report" || m.kind === "webhook") for (const id of ids) sent.add(id);
    if (m.kind === "retry") for (const [parent, child] of retries) if (ids.includes(child)) sent.add(parent);
    const order = m.role === "user" ? 0 : m.kind === "retry" ? 4 : m.kind === "report" || m.kind === "webhook" ? 9 : 1;
    add("message-" + m.id, m.at, m.role, title, m.text, ids, order, { status: m.status, dispatch, quiet: m.quiet });
  }
  for (const job of jobs) {
    const { id, output, review, report, retryOf } = job;
    if (!assigned.has(id)) {
      add("job-" + id, job.createdAt, "job", retryOf ? t("再次派发", "Reassigned") : t("派发任务", "Task assigned"), job.goal, [id], retryOf ? 4 : 1);
    }
    if (output != null) {
      add("worker-" + id, job.updatedAt, "worker", t("Worker 回报", "Worker report"), output, [id], retryOf ? 5 : 2,
        { worker: job.workerId, status: job.status });
    }
    if (review) add("review-" + id, review.at, "shadow", t("影子提醒", "Shadow alert"), review.text, [id], retryOf ? 6 : 3,
      { outcome: review.outcome });
    // A stored report can outlive the process-local conversation, or still need delivery.
    if (report && !sent.has(id) && !messages.some(m => m.role === "pa" && m.text === report.text && m.jobIds?.includes(id))) {
      add("report-" + id, job.deliveredAt, "pa", job.deliveredAt ? t("PA 回报", "PA report") : t("PA 回报 · 待交付", "PA report · Pending delivery"),
        report.text, [id], 9, { quiet: report.quiet });
    }
  }
  // Millisecond ties are frequent on local runtimes. Preserve causality within the same tick.
  return steps.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.order - b.order);
}

function bodyText(ctx, content, key, opened) {
  const body = ctx.el("p", "step-body", content);
  if (content.length < 420 && content.split("\n", 8).length < 8) return body;
  const details = ctx.el("details", "step-long", ctx.el("summary", "",
    ctx.el("span", "step-preview", content.slice(0, 140).replace(/\s+/g, " ").trim() + "…"),
    ctx.el("span", "step-show", t("展开全文 · ", "Show full text · ") + content.length.toLocaleString(locale) + t(" 字符", " characters")),
    ctx.el("span", "step-hide", t("收起正文", "Collapse"))), body);
  details.dataset.key = key;
  details.open = opened.has(key);
  return details;
}

function requestTimeline(ctx, group, steps, opened) {
  const { div, el, badge, link, hint, current } = ctx;
  const jobs = new Map(group.jobs.map(job => [job.id, job]));
  const members = new Map(current?.active.workers.map(w => [w.id, w.name]));
  const list = el("ol", "request-steps");
  for (const step of steps) {
    const { key, at, title, text, ids, role, worker, status } = step;
    const head = div("step-title", el("strong", "", title));
    for (const id of ids) {
      const job = jobs.get(id);
      if (job?.retryOf && step.order === 4) head.append(hint(job.retryOf + " →"));
      head.append(link("tasks/" + encodeURIComponent(id), id));
    }
    if (worker) head.append(hint(members.get(worker) || workerRef(worker, ctx.data)));
    if (status === "failed") head.append(badge(role === "worker" ? t("执行失败", "Run failed") : t("失败", "Failed"), "bad"));
    if (status === "pending") head.append(badge(t("处理中", "Processing"), "busy"));
    if (step.quiet) head.append(badge(t("静默 · 未通知", "Silent · No notification")));
    if (step.outcome) head.append(reviewBadge(ctx, step.outcome));
    head.append(el("time", "", at == null ? t("时间未记录", "Time not recorded") : fmt(at, true)));
    const row = el("li", "request-step step-" + role, head, text && bodyText(ctx, text, key, opened));
    if (step.dispatch) for (const id of ids) {
      const job = jobs.get(id);
      if (!job?.goal) continue;
      const owner = members.get(job.workerId) || workerRef(job.workerId, ctx.data);
      const goal = el("details", "step-goal", el("summary", "", t("派发内容 · ", "Assignment · ") + id + (owner ? " · " + owner : "")),
        el("p", "step-body", job.goal));
      goal.dataset.key = key + "-" + id;
      goal.open = opened.has(goal.dataset.key);
      row.append(goal);
    }
    row.dataset.step = key;
    list.append(row);
  }
  return list;
}

let historyRevision;
export function renderRequestHistory(root, ctx) {
  const { data, route, requestTrace, div, el, hint, button, technical } = ctx;
  root.hidden = route !== "traces" || !requestTrace;
  if (root.hidden) return;
  const groups = requests(data, ctx.traces);
  const group = requestTrace ? groups.find(g => g.traceId === requestTrace) : groups[0];
  const labels = groups.map(g => {
    const start = g.user ?? g.inputs[0] ?? g.messages[0];
    return [g.traceId, fmt(start?.at ?? g.jobs[0]?.createdAt, true) + " · " +
      (g.user ? short(g.user.text) : g.inputs[0]?.title ?? (g.jobs.length ? t("任务 ", "Task ") + g.jobs[0].id + t(" · 原消息未保留", " · Original message not retained") : short(start?.text)))];
  });
  const steps = group ? requestSteps(group) : [];
  const revision = JSON.stringify([requestTrace, labels, steps, ctx.current?.revision]);
  if (historyRevision === revision && root.firstChild) return;
  historyRevision = revision;
  const opened = new Set([...root.querySelectorAll("details[open]")].map(d => d.dataset.key));
  const selector = el("select", "request-picker");
  selector.setAttribute("aria-label", t("选择原请求", "Select original request"));
  if (!group) selector.add(new Option(t("选择原请求", "Select original request"), ""));
  for (const [id, title] of labels) selector.add(new Option(title, id));
  selector.value = group?.traceId || "";
  selector.onchange = () => { if (selector.value) technical({ traceId: selector.value }); };
  const head = div("request-head", el("h2", "", t("完整请求", "Full request")), labels.length ? selector : null,
    ctx.link("sessions", t("返回主会话", "Back to PA session")), button("link", () => technical({}), t("清空筛选", "Clear filters")));
  if (!group) {
    delete root.dataset.traceId;
    root.replaceChildren(head, div("empty-cell", requestTrace ? t("未保留该请求的正文或任务记录。", "No message or task records were retained for this request.") : t("收到消息后，这里会按时间展示对话与后台进展。", "Messages and background activity will appear here in order.")));
    return;
  }
  root.dataset.traceId = group.traceId;
  root.replaceChildren(head, div("request-meta", group.user && hint(origin(group.user.channel)),
    hint(stepCount(steps.length + " 个步骤", steps.length)), el("code", "", group.traceId),
    !group.user && !group.inputs.length && hint(t("仅展示保留的记录。", "Only retained records are shown."))),
    requestTimeline(ctx, group, steps, opened));
}

function reviewBadge(ctx, outcome) {
  const result = { done: t("已核实", "Verified"), partial: t("部分完成", "Partial"), blocked: t("遇到阻碍", "Blocked"), unknown: t("结果待确认", "Unconfirmed") };
  return ctx.badge(result[outcome] || t("结果待确认", "Unconfirmed"), outcome === "blocked" ? "bad" : outcome === "done" ? "" : "warn");
}

function shadowActivity(ctx, root) {
  const { data, traces, el, div, hint, link } = ctx;
  const inbox = data.shadowInbox;
  const roles = inbox?.byRole;
  const opened = new Set([...root.querySelectorAll("details[open]")].map(d => d.dataset.key));
  const observed = new Map();
  for (const event of traces) {
    if (event.actor !== "shadow" || event.phase !== "started") continue;
    if (!observed.has(event.operation)) observed.set(event.operation, new Set());
    observed.get(event.operation).add(event.traceId + "/" + event.spanId);
  }
  const runs = op => observed.get(op)?.size ?? 0;
  const briefs = [...paInputs(data, traces).values()].filter(m => m.kind === "brief" && m.text);
  const notes = [...briefs, ...(data.shadowNotes || []).filter(note =>
    !briefs.some(m => m.traceId === note.traceId && m.text === note.text))].sort((a,b) => b.at - a.at);
  const reviews = data.jobs.filter(job => job.review).sort((a,b) => b.review.at - a.review.at);
  const entry = (id, event, traceId, label) => div("shadow-entry",
    div("step-title", label, event.outcome && reviewBadge(ctx, event.outcome),
      el("time", "", fmt(event.at, true)), traceId && track(ctx, { traceId })),
    bodyText(ctx, event.text, id, opened));
  return [
    div("console-card inbox", heading(ctx, t("主会话同步", "PA session sync")),
      div("sync-stats", [
        [t("收到消息", "Messages received"), inbox?.received], [t("观察中", "Observing"), inbox?.active], [t("复核运行", "Reviews"), runs("shadow.review")],
        [t("影子运行时调用", "Shadow runtime calls"), runs("runtime.turn")],
      ].map(([label, value]) => div("", hint(label), el("strong", "", value ?? t("未记录", "Not recorded"))))),
      div("sync-breakdown", roles && hint(t("用户与定时消息 ", "User and scheduled messages ") + roles.user + " · PA " + roles.pa + " · Worker " + roles.worker + t(" · 影子 ", " · Shadow ") + roles.shadow),
        hint(t("最近同步 ", "Last sync ") + fmt(inbox?.lastAt, true)), hint(t(`观察 ${runs("shadow.observe")} 次`, "Observations {0}", runs("shadow.observe"))),
        hint(t(`唤醒 ${runs("shadow.wake")} 次`, "Wake-ups {0}", runs("shadow.wake"))))),
    div("console-card", heading(ctx, t("近期关注事项", "Recent observations"), null, null, notes.length),
      notes.length ? notes.slice(0, 10).map(note => entry("note-" + note.traceId + "-" + note.at,
        note, note.traceId, el("strong", "", note.kind === "brief" ? t("已提醒主 Agent", "PA alerted") : t("影子观察", "Shadow activity")))) : div("empty-cell", t("还没有需要特别留意的内容。", "Nothing to flag yet."))),
    div("console-card", heading(ctx, t("Worker 回报复核", "Worker report reviews"), "tasks", t("查看任务", "View tasks"), reviews.length),
      reviews.length ? reviews.slice(0, 10).map(job => entry("review-" + job.id, job.review, job.traceId,
        link("tasks/" + encodeURIComponent(job.id), job.id))) : div("empty-cell", t("影子复核 Worker 回报后，判断和提醒会显示在这里。", "Shadow’s findings and alerts from Worker reports appear here."))),
  ];
}

export function renderSession(root, ctx, headingRoot) {
  const { data, traces, route, current, el, div, hint, button, badge, link } = ctx;
  const session = data.session ?? {};
  const running = session.startedAt != null;
  const active = current?.active;
  const header = (name, ...extra) => div("page-title", el("h1", "", name), div("grow"), extra);
  function show(title, ...sections) {
    if (headingRoot) headingRoot.replaceChildren(title);
    else sections.unshift(title);
    root.replaceChildren(...sections);
  }
  const copyId = id => {
    if (!id) return null;
    const copy = button("link", async () => {
      try { await navigator.clipboard.writeText(id); ctx.toast(t("已复制会话 ID", "Session ID copied")); }
      catch { ctx.toast(t("复制失败，请手动选择会话 ID", "Could not copy. Select the session ID manually.")); }
    }, t("复制", "Copy"));
    return div("session-id", el("code", "", id), copy);
  };
  const heartbeats = active?.schedules?.filter(s => !s.notification) ?? [];
  const daily = traces.findLast(e => e.actor === "pa" && e.operation === "memory.daily");
  const dailyLink = daily && button("link", () => ctx.technical({ traceId: daily.traceId }),
    t("记忆整理 · ", "Memory review · ") + (phase[daily.phase] || t("已完成", "Completed")) + " · " + fmt(daily.occurredAt, true), ctx.icon("arrow"));
  if (route === "sessions") {
    const interrupt = button("secondary danger", () => sessionAction(ctx, "interrupt"), t("中断本轮", "Interrupt"));
    interrupt.disabled = !running || !session.canInterrupt;
    interrupt.title = !running ? t("当前没有运行中的前台轮次", "No active foreground turn") : !session.canInterrupt ? t("当前运行时不支持中断", "This runtime cannot interrupt a turn") : t("中断当前回答", "Interrupt current reply");
    const reset = button("primary", () => sessionAction(ctx, "new"), ctx.icon("add"), t("新会话", "New session"));
    reset.disabled = running || !!session.queued;
    const events = session.runtimeSessionId ? traces.filter(e =>
      e.actor === "pa" && e.sessionId === session.runtimeSessionId) : [];
    const tool = events.findLast(e => e.operation === "tool");
    const memory = data.memoryIndex;
    const modes = { "pa.start": t("启动中", "Starting"), "memory.daily": t("整理记忆", "Organizing memory"), schedule: t("处理定时消息", "Handling scheduled message"),
      "job.report": t("整理回报", "Preparing report"), "shadow.brief": t("处理影子提醒", "Handling Shadow alert") };
    const latest = running && traces.findLast(e => e.actor === "pa" && e.sessionId === session.sessionId
      && e.occurredAt >= session.startedAt && modes[e.operation]);
    const mainState = running ? (latest?.phase === "started" ? modes[latest.operation] : t("回复中", "Replying")) :
      session.pid ? t("常驻 · PID ", "Resident · PID ") + session.pid : session.sessionId ? t("空闲", "Idle") : t("尚未开始", "Not started");
    const memoryLink = memory && link("memory", t(
      memory.files + " 个文件 · " + memory.preferences + " 项偏好",
      "Files {0} · Preferences {1}", memory.files, memory.preferences,
    ));
    if (memoryLink) memoryLink.title = t("最近建立索引 ", "Last indexed ") + fmt(memory.indexedAt,true);
    show(header(t("主会话", "PA session"), dailyLink, interrupt, reset),
      info(ctx, [
        [t("主运行时", "PA runtime"), ctx.runtimeLabel], [t("主 Agent", "PA"), mainState],
        [t("主会话排队", "PA queue"), (session.queued ?? 0) + t(" 条", "")], [t("本轮耗时", "Current turn"), running ? timer(ctx, session.startedAt) : "—"],
        [t("主会话 ID", "PA session ID"), copyId(session.sessionId)], [t("运行时会话 ID", "Runtime session ID"), copyId(session.runtimeSessionId)],
        [t("记忆索引", "Memory index"), memoryLink],
        [t("最近工具", "Last tool"), tool ? (tool.toolName || t("名称未记录", "Name not recorded")) + " · " + fmt(tool.occurredAt) : t("暂无调用", "No calls yet")],
      ]));
  } else if (route === "shadow-session") {
    if (ctx.requestTrace) {
      const chosen = ctx.requestTrace;
      show(header(t("本轮影子轨迹", "Shadow trace for this turn"), link("shadow-agent/trace", t("全部影子轨迹", "All Shadow traces")),
        button("link", () => ctx.technical({ traceId: chosen }), t("查看完整链路", "View full trace"), ctx.icon("arrow"))),
        div("note-line", t("仅显示影子处理本轮请求的步骤 · ", "Only Shadow’s steps for this request · "), el("code", "", chosen)));
      return;
    }
    const checks = [...data.checks].reverse().slice(0, 8);
    const watcher = data.shadowSession;
    const busy = watcher?.startedAt != null;
    const last = traces.findLast(e => e.actor === "shadow" && e.operation === "runtime.turn");
    show(header("Shadow", link("tasks/schedule", t("心跳任务", "Heartbeats")), link("shadow", t("调整策略", "Edit policy"), ctx.icon("arrow"))),
      info(ctx, [
        [t("影子运行时", "Shadow runtime"), ctx.shadowRuntimeLabel],
        [t("当前状态", "Current status"), !watcher ? null : busy ? t("运行中", "Running") : watcher.runtimeSessionId ? t("待命", "Ready") : t("尚未开始", "Not started")],
        [t("影子排队", "Shadow queue"), watcher && watcher.queued + t(" 条", "")], [t("本轮耗时", "Current turn"), busy ? timer(ctx, watcher.startedAt) : "—"],
        [t("运行时会话 ID", "Runtime session ID"), copyId(watcher?.runtimeSessionId)],
        [t("常驻进程", "Resident process"), watcher?.pid ? "PID " + watcher.pid : t("未报告", "Not reported")],
        [t("最近调用", "Latest call"), last && div("row", fmt(last.occurredAt, true), track(ctx, { traceId: last.traceId }))],
        [t("影子心跳", "Shadow heartbeat"), link("tasks/schedule", heartbeats.filter(s => s.enabled).length + t(" 项已启用", " enabled"))],
      ]),
      ...shadowActivity(ctx, root),
      info(ctx, [[t("并行观察与复核", "Observe and review"), active?.shadow.reactive ? t("已启用", "Enabled") : t("已停用", "Disabled")],
        [t("核实中", "Verifying"), data.checks.filter(c => c.status === "pending").length],
        [t("主动关注", "Proactive monitoring"), active?.shadow.proactive ? t("已启用", "Enabled") : t("已停用", "Disabled")],
        [t("活动目标", "Active goals"), data.goals.filter(g => g.enabled).length]]),
      div("console-card", heading(ctx, t("近期核实", "Recent checks"), "goals", t("关注与研究", "Goals & research")),
        table(ctx, [t("编号", "ID"), t("核实问题", "Question to verify"), t("时间", "Time"), t("状态", "Status"), t("操作", "Actions")], checks.map(c => [
          c.id, clipped(ctx, c.question), fmt(c.createdAt, true), ctx.status(c.status),
          div("row", track(ctx, { traceId: c.traceId }), c.status === "pending" &&
            button("link danger", () => ctx.send("/dismiss " + c.id), t("取消", "Cancel"))),
        ]), t("暂无核实请求", "No checks yet"))), last && link("shadow-agent/trace/" + encodeURIComponent(last.traceId), t("查看最近一轮的轨迹与输入输出", "View latest trace and turn details"), ctx.icon("arrow")));
  } else {
    show(header(t("全局轨迹检索", "Search all traces")),
      div("note-line", t("按轨迹、会话、任务或运行时查找。展开事件查看耗时和因果关系。", "Search by trace, session, task or runtime. Expand events to review timing and dependencies.")));
  }
}

const settingHints = {
  settings: t("模型、目录与调试", "Models, folder & debug"),
  channels: t("微信、飞书与通知", "Chat apps & notifications"),
  service: t("自启动、更新与停止", "Startup, updates & stop"),
  recall: t("定时或立即整理", "Daily or manual review"),
  background: t("定时任务与影子心跳", "Schedules & heartbeats"),
  goals: t("文件与关键词", "Files & keywords"),
  observation: t("Hook 与本机会话", "Hooks & local sessions"),
  plugins: t("已加载的插件", "Loaded plugins"),
  network: t("端口与访问范围", "Port & access"),
};
export const settingsHint = id => Object.hasOwn(settingHints, id) ? settingHints[id] : "";

export function renderSettingsNav(sub, { route, sections, symbols, el, link, icon }) {
  let select = sub.querySelector("select");
  if (!select) {
    const system = new Set(Object.keys(sections));
    const general = ["settings", "channels", "service"];
    const tasks = ["background", "recall", "goals", "observation"];
    for (const id of [...general, ...tasks]) system.delete(id);
    const groups = [
      [t("常用设置", "General"), general],
      [t("任务与记忆", "Tasks & memory"), tasks],
      [t("系统", "System"), [...system]],
    ];
    sub.setAttribute("role", "navigation");
    sub.setAttribute("aria-label", t("实例设置", "Instance settings"));
    select = el("select", "settings-picker");
    select.setAttribute("aria-label", t("切换设置页面", "Choose a settings page"));
    select.onchange = () => { location.hash = select.value; };
    for (const [name, ids] of groups) {
      const group = el("optgroup");
      group.label = name;
      for (const id of ids) {
        if (!Object.hasOwn(sections, id)) continue;
        if (!group.firstChild) {
          select.append(group);
          sub.append(el("strong", "", name));
        }
        const hint = settingsHint(id);
        const option = el("option", "", sections[id]);
        option.title = hint;
        option.value = id;
        group.append(option);
        sub.append(link(id, icon(symbols[id]), el("span", "", sections[id], hint && el("small", "", hint))));
      }
    }
    sub.append(select);
  }
  select.value = route;
  sub.querySelector("[aria-current]")?.removeAttribute("aria-current");
  const active = sub.querySelector('a[href="#' + route + '"]');
  active.setAttribute("aria-current", "page");
  active.scrollIntoView({ block: "nearest", inline: "nearest" });
}

let loginPending = false;

function autostartCard(ctx) {
  const { data: { autostart: state }, div, el, hint, toast } = ctx;
  const title = t("登录时自动启动 Pasa", "Start Pasa at login");
  const unavailable = {
    platform: t("支持 macOS 和使用 systemd 用户服务的 Linux。", "Available on macOS and Linux with a systemd user manager."),
    temporary: t("登录自启动需要持久化实例和固定端口。", "Start at login requires persistent data and a fixed port."),
    password: t("请用 --password-file 启动再设置自启动。Pasa 不保存输入或环境变量中的密码。", "Launch with --password-file to enable start at login. Pasa does not save passwords entered at the prompt or supplied by environment variables."),
    systemd: t("未检测到当前用户的 systemd 服务。", "No systemd user manager detected for this account."),
    conflict: t("已有同名登录项或文件被修改，请先检查。Pasa 会保留原文件。", "A login item conflicts or has been edited. Review it first. Pasa will leave it untouched."),
    access: t("读取失败，请检查当前用户的登录项权限。", "Could not read login items. Check permissions for this account."),
  };
  const input = el("input");
  input.type = "checkbox";
  input.name = "autostart";
  input.checked = state.enabled;
  input.disabled = loginPending || !ctx.online || !state.supported;
  input.setAttribute("role", "switch");
  input.setAttribute("aria-label", title);
  input.setAttribute("aria-describedby", "autostart-note");
  const note = hint(state.supported
    ? t("仅对当前系统用户生效。下次登录时从同一目录启动本机后台，沿用此实例的配置。终端里的密钥不会写入登录项。",
      "Only for this account. At the next login, start the local service in the same directory with this profile. Terminal secrets are not copied.")
    : unavailable[state.reason] ?? unavailable.platform);
  note.id = "autostart-note";
  input.addEventListener("change", async () => {
    const enabled = input.checked;
    input.disabled = loginPending = true;
    try {
      const response = await fetch("/api/autostart", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled }) });
      if (!response.ok || (await response.json()).enabled !== enabled) throw new Error();
      toast(enabled ? t("已开启，下次登录时自动启动。", "Pasa will start at your next login.")
        : t("已关闭自启动，当前服务继续运行。", "Start at login is off. Pasa is still running."));
    } catch {
      input.checked = state.enabled;
      toast(t("无法确认设置，请检查本机连接和登录项权限。", "Could not confirm the change. Check your connection and login item permissions."));
    } finally {
      loginPending = false;
      await ctx.refresh();
    }
  });
  return div("console-card login-start", el("label", "preference",
    el("span", "grow", el("strong", "", title), note), input));
}

const updateModes = {
  off: [t("仅手动", "Manual only"), t("只在你发起检查时查询新版本。", "Check for updates only when requested.")],
  notify: [t("检查并提醒", "Check and notify"), t("自动检查新版本，等你同意后再安装。", "Check automatically and ask before installing.")],
  auto: [t("自动安装", "Auto-install"), t("发现兼容的新版本后自动安装，下次启动服务时生效。", "Install compatible updates automatically. New versions take effect when Pasa restarts.")],
};
let updatePending;

function updateCard(ctx) {
  const { data: { updates: state }, div, el, hint, button, badge, icon, row, toast } = ctx;
  const { enabled, version, available, checkedAt, installed, mode, error, notes } = state;
  const busy = state.busy ?? updatePending;
  const candidate = available && available !== installed && available !== version;
  const staged = installed && installed !== version;
  const disabled = !ctx.online || !enabled || !!busy;
  const stamp = checkedAt ? t("上次检查 ", "Last checked ") + fmt(checkedAt, true) : t("尚未检查", "Not checked yet");
  const status = busy === "installing" ? badge(t("正在安装", "Installing"), "busy")
    : busy === "checking" ? badge(t("正在检查", "Checking"), "busy")
    : !enabled ? badge(t("更新未启用", "Updates disabled"))
    : error ? badge(t("更新异常", "Update error"), "warn")
    : candidate ? badge(t("可更新至 v", "Update available · v") + available, "busy")
    : staged ? badge(t("等待重启", "Restart needed"), "good")
    : checkedAt && badge(t("已是最新版本", "Up to date"), "good");
  async function submit(input) {
    if (updatePending || disabled || (input.action === "mode" && input.mode === mode)) return;
    updatePending = { check: "checking", install: "installing", mode: "saving" }[input.action];
    card.querySelectorAll("button").forEach(b => { b.disabled = true; });
    if (input.action === "check") check.textContent = t("正在检查…", "Checking…");
    if (input.action === "install") install.textContent = t("正在安装…", "Installing…");
    card.setAttribute("aria-busy", "true");
    try {
      const response = await fetch("/api/updates", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(input) });
      const result = await response.json();
      if (!response.ok || result.error) toast(result.error ? errorText(result.error) : t("操作未完成，请刷新后重试。", "Action incomplete. Refresh and try again."));
      else if (input.action === "mode") toast(t("更新方式已保存。", "Update preference saved."));
      else if (result.installed && result.installed !== result.version) toast("v" + result.installed + t(" 已安装，下次启动服务时生效。", " installed. Restart Pasa to use it."));
      else if (!result.busy) toast(result.available ? t("发现新版本 v", "New version found · v") + result.available : t("检查完成。", "Check complete."));
    } catch {
      toast(t("未收到更新结果，请检查本机服务。", "No update result received. Check the local service."));
    } finally {
      updatePending = undefined;
      await ctx.refresh();
    }
  }
  const check = button("secondary", () => submit({ action: "check" }), icon("refresh"), t("检查更新", "Check for updates"));
  if (staged) check.disabled = true;
  const install = candidate && button("primary", () => submit({ action: "install", version: available }), t("安装 v", "Install v") + available);
  const modes = div("switch", Object.entries(updateModes).map(([value, [name]]) => {
    const item = button("", () => submit({ action: "mode", mode: value }), name);
    item.setAttribute("aria-pressed", String(mode === value));
    return item;
  }));
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", t("更新方式", "Update mode"));
  const card = div("console-card npm-update",
    div("update-line", div("update-mark", icon("brand")), div("grow",
      row(el("h2", "", "Pasa v" + version), status),
      hint((enabled ? t("可信 npm 更新源已配置", "Trusted npm registry configured") : t("npm 更新", "npm updates")) + " · " + stamp)), row(check, install)),
    staged && div("update-message", "v" + installed + t(" 已安装，下次启动服务时生效。", " installed. Restart Pasa to use it.")),
    (candidate || staged) && notes && el("p", "update-notes", notes),
    error && el("p", "update-notes danger", errorText(error)),
    div("update-line", div("grow", el("strong", "", t("更新方式", "Update mode")),
      hint(enabled ? updateModes[mode][1] : state.reason ? errorText(state.reason) : t("请先配置可信的 npm 更新源。", "Set up a trusted npm registry first."))), modes));
  if (disabled) card.querySelectorAll("button").forEach(b => { b.disabled = true; });
  card.setAttribute("aria-busy", String(!!busy));
  return card;
}

let registering = false;
function renderObservation(root, ctx) {
  const { div, el, hint, link, icon, portrait, badge, button, data, toast } = ctx;
  const instructions = {
    claude: t("开启后，照常新开 Claude Code 会话即可。", "After enabling, start a new Claude Code session as usual."),
    codex: t("开启后，在 Codex 的 /hooks 或设置中审核并信任 Pasa 命令。", "After enabling, review and trust the Pasa commands in Codex via /hooks or Settings."),
    deepseek: t("请先退出 DSH，再切换开关。重新打开后生效。", "Quit DSH before changing this switch. Reopen it to apply the change."),
  };
  const scope = el("p", "page-heading", t("开启后收集所有目录的新活动，不扫描历史。输入、最终回复和会话步骤在本机保留 7 天。关闭后移除本实例的 Hook 并隐藏记录。", "Capture new activity across all folders. Pasa keeps prompts, final replies and session steps locally for 7 days. Turning it off removes this instance’s hooks and hides its records."));
  scope.id = "observation-scope";
  async function configure(runtime, enabled) {
    if (registering) return;
    registering = true;
    try {
      const response = await fetch("/api/observation", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime, enabled }) });
      if (!response.ok) throw new Error();
      toast(enabled ? instructions[runtime] : t("已移除本实例的 Hook。", "Removed this instance’s hooks."));
    } catch {
      toast(t("无法修改 Hook，请检查运行时配置文件和写入权限。", "Could not update hooks. Check runtime settings and write permissions."));
    } finally { registering = false; await ctx.refresh(); }
  }
  const cards = localGroups(data).map(item => {
    const state = item.settings;
    const latest = item.sessions[0];
    const ready = state.registered && state.listening;
    const toggle = el("input");
    toggle.type = "checkbox";
    toggle.name = "observe-" + item.id;
    toggle.checked = state.enabled;
    toggle.disabled = registering || !ctx.online || !state.supported;
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", item.name);
    toggle.setAttribute("aria-describedby", scope.id);
    toggle.onchange = () => {
      toggle.disabled = true;
      void configure(item.id, toggle.checked);
    };
    const files = el("details", "hook-files", el("summary", "", t("Hook 配置文件", "Hook settings files")),
      ...state.paths.map(path => el("code", "", path)));
    files.id = "hook-files-" + item.id;
    files.open = !!root.querySelector("#" + files.id)?.open;
    const expand = state.workspace && button("link", () => configure(item.id, true), t("观察所有目录", "Observe all folders"));
    if (expand) expand.disabled = toggle.disabled;
    const label = !state.enabled ? badge(t("已关闭", "Off")) : !ready ? badge(t("注册异常", "Check registration"), "warn")
      : latest ? badge(t("已收到事件", "Events received"), "good") : badge(t("已注册 · 等待事件", "Registered · Waiting for events"), "busy");
    const face = link(localPath(item.id), portrait(item));
    face.setAttribute("aria-label", item.name);
    return div("console-card hook-card", face, div("grow", div("row", link(localPath(item.id), el("strong", "", item.name), icon("forward")), label),
      hint(instructions[item.id]),
      state.workspace && div("row", hint(t("仅观察", "Limited to")), el("code", "", state.workspace), expand),
      latest && hint(t("最近事件 · ", "Latest event · ") + fmt(latest.updatedAt, true)), files),
      el("div", "preference", toggle));
  });
  root.replaceChildren(div("page-title", el("h1", "grow", t("本地观察", "Local observation")),
    link("workers", t("打开 Pasa Club", "Open Pasa Club"), icon("arrow"))),
    scope, ...cards,
    ...(!data.observation[0]?.supported ? [div("console-card config-note", hint(t("请在 macOS 或 Linux 上使用持久化实例。临时试用不会改写运行时配置。", "Use a persistent profile on macOS or Linux. Demos leave runtime settings untouched.")))] : []),
    div("console-card config-note", hint(t("观察不会接管会话。向 PA 与影子共享活动状态需单独开启，分享内容不含会话正文。", "Sessions remain read-only. Sharing activity status with PA and Shadow is optional and excludes message text.")),
      link("shadow", t("状态共享设置", "Sharing settings"), icon("arrow"))));
}

export function renderConfig(root, ctx) {
  const { data, route, current, div, el, link, hint, badge, icon } = ctx;
  if (route === "observation") {
    if (data.observation) return renderObservation(root, ctx);
    return root.replaceChildren(el("h1", "", t("本地观察", "Local observation")),
      hint(ctx.lastRefresh ? t("当前服务未提供观察设置。", "Observation settings are unavailable on this service.") : t("正在读取设置…", "Loading settings…")));
  }
  const active = current?.active;
  if (route === "background") {
    const count = pa => {
      const total = active?.schedules?.filter(rule => rule.enabled && !!rule.notification === pa).length;
      return total == null ? t("未报告", "Not reported") : t(total + " 项已启用", "{0} enabled", total);
    };
    root.replaceChildren(div("page-title", el("h1", "grow", t("后台任务", "Background tasks")),
      link("tasks/list", t("查看运行记录", "View run history"), icon("arrow"))),
      info(ctx, [
        [t("执行方式", "Execution"), t("本机只读", "Local, read only")],
        [t("最大并发", "Concurrency"), data.workerConcurrency ? data.workerConcurrency + t(" 个独立会话", " independent sessions") : t("未报告", "Not reported")],
        [t("PA 定时任务", "PA schedules"), count(true)], [t("影子心跳", "Shadow heartbeat"), count(false)],
      ]),
      div("console-card config-note",
        hint(t("定时任务交给 PA，心跳唤醒影子巡查。", "Scheduled requests go to PA. Heartbeats wake Shadow for a check.")),
        link("tasks/schedule", t("管理定时规则", "Manage schedules"), icon("arrow")),
        link("tasks/heartbeat", t("新建影子心跳", "New Shadow heartbeat"), icon("arrow"))),
      div("console-card config-note",
        hint(t("在 Worker 设置里选择运行时、工作目录和超时。", "Choose a runtime, working directory and timeout for each Worker.")),
        link("roster", t("配置 Worker", "Configure Workers"), icon("arrow"))));
    return;
  }
  const entries = {
    network: [t("网络", "Network"), [
      [t("管理地址", "Console address"), location.origin],
      [t("监听地址", "Listen address"), data.webAccess?.host ?? "127.0.0.1"],
      [t("控制台访问范围", "Console access"), data.webAccess?.origin ? t("HTTPS 反向代理", "HTTPS reverse proxy")
        : data.webAccess?.host === "0.0.0.0" ? t("全部 IPv4 网卡", "All IPv4 interfaces") : t("仅这台电脑", "This host only")],
      [t("密码登录", "Password login"), data.webAccess ? t("已开启", "Enabled") : t("未开启", "Off")],
    ], t("本机 Web 可同时接入多个私聊。微信和 Telegram 由 Pasa 主动收取消息，无需公网地址。飞书和 Lark 需准备接收推送的公网 HTTPS 地址，只转发消息回调，勿公开控制台。", "Connect multiple direct chats. Pasa polls WeChat and Telegram without a public address. Feishu and Lark need a public HTTPS endpoint. Forward only the message callback and keep the console private."), "channels", t("设置消息渠道", "Channel settings")],
    service: [t("服务与账号", "Service & accounts"), [
      [t("本地服务", "Local service"), ctx.online ? t("已连接", "Connected") : t("重连中", "Reconnecting")], [t("主动通知", "Notifications"), active ? channelDestinations(active).defaultLabel : t("读取中", "Loading")],
      [t("消息渠道", "Channels"), ctx.online ? channelSummary(data, active).text : t("状态未知", "Status unknown")], [t("模型账号", "Model accounts"), t("由本机运行时管理", "Managed by local runtimes")],
    ], t("默认与本机 Web 共用 PA 会话和记忆。添加私聊时可以选择独立上下文。模型登录和授权需在对应运行时中完成。", "Direct chats share the Web PA session and memory by default. You can isolate each chat when adding it. Sign in and authorize each model in its runtime."), "channels", t("查看账号绑定", "View linked accounts")],
  };
  const [title, fields, note, target, action] = entries[route];
  root.replaceChildren(div("page-title", el("h1", "grow", title),
    route === "service" && data.service && ctx.button("secondary stop-action", ctx.stopService, icon("power"), t("停止 Pasa", "Stop Pasa"))));
  if (route === "service" && data.autostart) root.append(autostartCard(ctx));
  if (route === "service" && data.updates) root.append(updateCard(ctx));
  if (route === "network") root.append(div("console-card config-note", icon("tree"),
    hint(data.webAccess ? t("登录有效期为 12 小时。退出登录不会停止服务。HTTP 未加密，公网访问请使用 HTTPS 反向代理。", "Sign-in lasts 12 hours. Signing out leaves Pasa running. HTTP is unencrypted. Use an HTTPS reverse proxy for internet access.")
      : t("在可信内网远程管理，可用 pasa --web --host 0.0.0.0 --password 启动。公网访问请使用 HTTPS 反向代理。", "For remote access on a trusted network, start with pasa --web --host 0.0.0.0 --password. Use an HTTPS reverse proxy for internet access."))));
  root.append(info(ctx, fields), div("console-card config-note", hint(note), link(target, action, icon("arrow"))));
}

// A trace can contain several actors. The root identifies the logical session.
// The PA may resume or receive a report on another runtime thread.
export function paRoots(data, traces, history = false) {
  const id = data.session?.sessionId;
  const roots = new Map();
  if (!id && !history) return roots;
  for (const e of traces) {
    if ((!history && e.sessionId !== id) || e.phase !== "started") continue;
    // A heartbeat only enters this view when the PA actually receives a brief.
    if (e.actor === "pa" && e.operation === "shadow.brief") {
      if (!roots.has(e.traceId)) roots.set(e.traceId, e);
    } else if (!e.parentSpanId && !e.jobId && ((e.actor === "user" && e.operation === "message")
      || (e.actor === "pa" && ["pa.start", "memory.daily", "schedule"].includes(e.operation)))) {
      roots.set(e.traceId, e);
    }
  }
  return roots;
}
const day = at => new Date(at).toLocaleDateString("sv-SE");
const time = at => new Date(at).toTimeString().slice(0, 8);
const runtime = id => ({ deepseek: "DeepSeek Harness", codex: "Codex", claude: "Claude Code" })[id] || id || t("运行时未报告", "Runtime not reported");
const phase = { failed: t("失败", "Failed"), interrupted: t("已中断", "Interrupted"), cancelled: t("已取消", "Cancelled"), started: t("进行中", "In progress"), pending: t("待发送", "Pending") };
const n = value => value == null ? "—" : value.toLocaleString(locale);
const paMetrics = u => u ? t("输入 ", "Input ") + n(u.inputTokens) + t(" · 输出 ", " · Output ") + n(u.outputTokens) + t(" · 缓存 ", " · Cached ") + n(u.cachedInputTokens) : "";

export function paTimeline(data, traces, focus, history = false) {
  const roots = paRoots(data, traces, history || !!focus);
  const belongs = id => roots.has(id) && (!focus || focus === id);
  const messages = data.messages.filter(m => belongs(m.traceId) && (m.role === "user" || m.role === "pa"));
  const jobs = new Map(data.jobs.filter(j => belongs(j.traceId)).map(j => [j.id, j]));
  const inbound = paInputs(data, traces), starts = new Map(), shadowEvents = new Set();
  const spans = new Map(), steps = [], reports = new Map(), context = new Map();
  for (const e of traces) {
    if (!belongs(e.traceId)) continue;
    if (e.actor === "shadow") shadowEvents.add(e.id);
    if (e.actor !== "pa") continue;
    if (e.phase === "started") starts.set(e.spanId, e);
    if (e.operation === "model") {
      const items = reports.get(e.parentSpanId) || [];
      items.push(e);
      reports.set(e.parentSpanId, items);
    } else if (e.operation === "context") context.set(e.traceId, e);
    else spans.set(e.spanId, e);
  }
  function add(e, kind, label, text, extra = {}) {
    steps.push({ traceId: e.traceId, key: e.id, at: e.occurredAt ?? e.at, duration: e.durationMs,
      state: phase[e.phase ?? e.status], kind, label, text, ...extra });
  }
  const mesh = new Map((data.paInputs || []).filter(m => m.kind === "mesh").map(m => [m.spanId, m]));
  const meshRoots = new Set(), arrivals = new Set();
  for (const e of traces) {
    if (e.plugin !== "mesh" || e.operation !== "message" || !belongs(e.traceId)) continue;
    meshRoots.add(e.spanId);
    const input = mesh.get(e.spanId);
    if (e.phase === "started") {
      if (input?.mesh?.phase === "release") continue;
      const type = input?.mesh?.type === "dispatch" ? t("外部委托", "Delegation") : t("外部咨询", "Consultation");
      if (input?.mesh?.requestId) {
        if (arrivals.has(input.mesh.requestId)) continue;
        arrivals.add(input.mesh.requestId);
      }
      add(e, "user", "Mesh", input?.text || t("外部请求正文未保留", "External request not retained"), {
        source: input ? type + " · " + input.name : undefined, state: null,
      });
    } else if (e.phase === "completed" && input?.mesh?.decision) {
      const release = input.mesh.phase === "release";
      const outcome = (release ? {
        allow: t("PA 判断本次回复可以分享", "PA decided this reply can be shared"),
        owner: t("PA 将回复交给主人审核", "PA referred this reply to the owner"),
        reject: t("PA 拒绝分享本次回复", "PA declined to share this reply"),
      } : {
        allow: t("PA 按本机规则允许本次请求", "PA allowed this request under local rules"),
        owner: t("PA 将本次请求交给主人审批", "PA referred this request to the owner"),
        reject: t("PA 拒绝本次请求", "PA rejected this request"),
      })[input.mesh.decision];
      add(e, "manage", release ? t("外发判断", "Reply decision") : t("准入", "Admission"), outcome, { source: "Mesh · " + input.name });
    } else if (e.phase === "completed" && input?.mesh?.reply) {
      add(e, "pa", t("回复", "Reply"), input.mesh.reply, { source: "Mesh · " + input.name });
    }
  }
  const inputs = new Map(messages.filter(m => m.role === "user").map(m => [m.traceId, m]));
  for (const [id, root] of roots) {
    if (!belongs(id) || root.actor !== "user" || root.plugin === "mesh") continue;
    if (root.plugin === "webhook") {
      const m = inbound.get(root.spanId);
      add(root, "user", "Webhook", m?.text || t("外部事件正文未保留", "External event not retained"), {
        source: m?.name, state: null, spanId: root.spanId,
      });
      continue;
    }
    const input = inputs.get(id);
    add(input || root, "user", t("用户", "User"), input?.text || t("原消息未保留", "Original message not retained"), { source: channel[input?.channel], state: null });
  }
  for (const check of data.checks || []) {
    if (belongs(check.traceId)) add(check, "advice", t("咨询", "Consult"), check.question, {
      at: check.createdAt, key: "ask-" + check.id, source: t("影子 · ", "Shadow · ") + check.id, state: null,
    });
  }
  const seen = new Set();
  for (const m of messages) {
    if (m.role !== "pa" || (!m.text && m.status === "pending")) continue;
    if (m.kind === "report" || m.kind === "retry" || m.kind === "webhook") {
      for (const id of m.jobIds || []) seen.add(m.kind === "retry" ? jobs.get(id)?.retryOf : id);
    }
    add(m, "pa", m.kind === "startup" ? t("报到", "Greeting") : t("回复", "Reply"), m.text || (m.quiet ? t("本轮未返回正文", "No text returned this turn") : ""), {
      source: m.quiet ? undefined : channel[m.channel], jobId: m.jobIds?.[0], duration: null, quiet: m.quiet,
    });
  }
  for (const job of jobs.values()) {
    if (job.deliveredAt && job.report?.text && !seen.has(job.id)) {
      add(job, "pa", t("回复", "Reply"), job.report.text, { at: job.deliveredAt, jobId: job.id, key: "report-" + job.id, quiet: job.report.quiet });
    }
  }
  for (const e of spans.values()) {
    const job = jobs.get(e.jobId);
    const ref = { jobId: e.jobId };
    const start = starts.get(e.spanId) ?? e;
    switch (e.operation) {
      case "approval":
      case "delivery": {
        const label = {
          "mesh.pending": t("回复留在本机等待主人审核", "Reply held for owner review"),
          "mesh.rejected": t("本次回复未获放行", "Reply withheld"),
          "mesh.allow": t("按直接回复规则放行，对端可获取回复", "Direct replies enabled · reply available to peer"),
          "mesh.pa": t("PA 已放行，对端可获取回复", "PA approved · reply available to peer"),
          "mesh.owner": t("主人已核准这条回复", "Owner approved this exact reply"),
          "mesh.shared": t("已核对公开依据，允许对端获取回复", "Published evidence verified · reply available to peer"),
        }[e.plugin];
        if (label) add(e, "manage", t("外发", "Release"), label, { source: "Mesh", state: null, release: e.plugin });
        break;
      }
      case "pa.start":
        add(e, "start", t("启动", "Startup"), e.phase === "failed" ? t("启动问候未完成", "Startup greeting incomplete") : t("后台启动 · 唤醒主 Agent", "Service started · Wake PA"),
          { at: roots.get(e.traceId).occurredAt, duration: null });
        break;
      case "memory.index": add(e, "memory", t("记忆", "Memory"), t("建立主 Agent 记忆索引", "Build PA memory index")); break;
      case "memory.daily":
        add(e, "memory", t("整理", "Review"), t("记忆整理 · 汇总当日记录和影子笔记", "Memory review · Summarize daily activity and Shadow notes"), { at: start.occurredAt });
        break;
      case "schedule":
      case "shadow.brief": {
        const input = inbound.get(e.spanId);
        const scheduled = e.operation === "schedule";
        add(e, scheduled ? "schedule" : "advice", scheduled ? t("定时", "Schedule") : t("影子", "Shadow"), input?.text || t("正文未保留", "Message not retained"), {
          ...ref, at: start.occurredAt, source: input?.title, duration: null, key: start.id, spanId: e.spanId,
        });
        break;
      }
      case "job.dispatch": {
        if (meshRoots.has(e.parentSpanId) && e.phase === "failed") {
          add(e, "error", t("拦截", "Blocked"), mesh.get(e.spanId)?.mesh?.error || t("外部委托未通过校验", "External assignment refused"));
          break;
        }
        const worker = data.members?.get(job?.workerId) || workerRef(job?.workerId, data);
        add(e, "dispatch", job?.retryOf ? t("改派", "Reassign") : t("派发", "Assign"), (worker ? worker + " · " : "") + (job?.goal || t("任务目标未记录", "Goal not recorded")), ref);
        break;
      }
      case "job.report":
        // These are PA inputs, not the Worker's or Shadow's internal spans.
        if (job) {
          const at = start.occurredAt;
          add(e, "notice", t("回报", "Report"), (data.members?.get(job.workerId) || workerRef(job.workerId, data) || t("后台任务", "Background tasks")) + " · " +
            (job.status === "failed" ? t("执行出错，没有可用结果", "Run failed with no usable result") : job.output || t("未提供正文", "No text provided")),
            { ...ref, at, key: "input-" + start.id, state: null, duration: null });
          if (job.review) add(e, "advice", t("影子", "Shadow"), job.review.text,
            { ...ref, at, key: "advice-" + start.id, state: null, duration: null, spanId: e.spanId });
        }
        break;
      case "manage": add(e, "manage", t("设置", "Settings"), t("管理实例配置与偏好", "Manage instance settings and preferences")); break;
      case "reply.parse": add(e, "error", t("解析", "Parse"), t("未能识别本轮回复", "Could not parse this reply")); break;
      case "shadow.request": add(e, "error", t("核实", "Verify"), t("提交核实请求", "Submit verification request")); break;
      case "tool": add(e, "tool", t("工具", "Tool"), e.toolName || t("名称未记录", "Name not recorded"), ref); break;
      case "runtime.turn": {
        const parent = spans.get(e.parentSpanId);
        const verified = shadowEvents.has(start.causationId);
        if (verified) {
          const opinion = inbound.get(e.spanId);
          add(e, "advice", t("影子", "Shadow"), opinion?.text || t("核实意见未保留", "Verification notes not retained"), {
            at: start.occurredAt, key: "opinion-" + start.id, state: null, duration: null, source: t("核实", "Verify"),
          });
        }
        const why = inbound.get(e.parentSpanId)?.kind === "webhook" ? t("处理 Webhook", "Handle webhook")
          : meshRoots.has(e.parentSpanId) ? t("处理 Mesh 来信", "Handle Mesh request") : verified ? t("核实后答复", "Reply after verification") : {
          "job.report": t("整理任务回报", "Prepare task report"), "pa.start": t("生成启动问候", "Generate startup greeting"), "memory.daily": t("整理当日记忆", "Review daily memory"),
          schedule: t("处理定时消息", "Handling scheduled message"), "shadow.brief": t("判断影子提醒", "Assess Shadow alert"),
        }[parent?.operation] ?? (e.parentSpanId === roots.get(e.traceId).spanId ? t("回复用户", "Reply to user") : t("核实后答复", "Reply after verification"));
        const models = reports.get(e.spanId);
        for (const [index, usage] of (models || [e]).entries()) {
          add(usage, "model", t("模型", "Model"), runtime(e.runtime) + " · " + why, {
            ...ref, turn: e, key: start.id + "-" + index, usage: usage.usage, session: e.sessionId, state: phase[e.phase], input: parent?.operation, parentSpanId: e.parentSpanId,
            duration: models?.length > 1 ? null : e.durationMs,
            context: !verified && (parent?.operation === "pa.start" || e.parentSpanId === roots.get(e.traceId).spanId)
              ? context.get(e.traceId)?.durationMs : null,
          });
        }
        break;
      }
    }
  }
  const order = ["start", "memory", "user", "schedule", "notice", "advice", "model", "tool", "manage", "dispatch", "error", "pa"];
  // The PA can finish a reply and the host can hold or release it in the same millisecond.
  const rank = step => step.release ? order.length + Number(step.release !== "mesh.pending") : order.indexOf(step.kind);
  return steps.sort((a,b) => b.at - a.at || rank(b) - rank(a));
}

// Keep the original text in the expander. Links and markup obscure the summary.
function preview(text) {
  return text.replace(/\[([^\]\n]+)\]\((?:<[^>\n]+>|[^)\n]+)\)/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/^\s*#{1,6}\s+/gm, "");
}

function entry(ctx, step, opened) {
  const { el, div, hint, button, link, technical, elapsed, icon } = ctx;
  const { at, kind, label, state, text, duration, traceId, jobId, source, usage, context } = step;
  const clock = el("time", "", time(at));
  clock.title = day(at) + " " + time(at) + "." + String(at % 1000).padStart(3,"0");
  const info = div("pa-extra", state && el("span", "pa-state", state),
    jobId && el("code", "", jobId), step.quiet && hint(t("静默 · 未通知", "Silent · No notification")), source && hint(source), usage && hint(paMetrics(usage)),
    duration != null && el("span", "pa-duration", elapsed(duration)));
  const summary = el("summary", "", clock, el("span", "pa-tag", label),
    el("span", "pa-line", preview(text)), info, icon("down"));
  const node = el("details", "pa-event", summary, div("pa-detail",
    el("p", "", text),
    context != null && hint(t("准备本轮输入 ", "Turn input prepared in ") + elapsed(context) + t(" · 在当前会话中标注消息来源和最新任务编号。", " · Added the message source and latest task ID to this session.")),
    step.session && hint(t("运行时会话 ", "Runtime session ") + step.session),
    usage && hint("Token · " + paMetrics(usage) + (usage.costUSD != null ? " · $" + usage.costUSD : "")),
    div("row", jobId && link("tasks/" + encodeURIComponent(jobId), t("任务 ", "Task ") + jobId + t(" 与工具记录", " and tool history")),
      kind === "advice" && link("shadow-session/" + encodeURIComponent(traceId), t("查看影子步骤", "View Shadow steps")),
      button("link", () => technical({ traceId }), t("查看完整链路", "View full trace"), icon("arrow")))));
  node.dataset.kind = kind;
  node.dataset.key = step.key;
  const prior = opened.get(step.key);
  if (step.turn && ctx.data.debug) {
    const mark = el("span", "turn-hint", t("输入与输出", "Input and output"));
    summary.children[2].append(mark);
    attachTurn(node, step.turn, ctx, node.lastChild, prior);
  }
  node.open = !!prior;
  if (jobId && ["dispatch","notice"].includes(kind)) {
    const action = link("tasks/" + encodeURIComponent(jobId), t("看步骤", "Steps"));
    action.className = "pa-drill";
    action.onclick = event => event.stopPropagation();
    const job = ctx.data.jobs.find(j => j.id === jobId);
    if (job && kind === "dispatch") info.append(ctx.status(ctx.jobProgress(job)));
    info.append(action);
  }
  return node;
}

let currentKey, selectedDay = "", showRequest = false, history = false, size = 80, revision;
export function renderPaHistory(root, ctx) {
  root.hidden = ctx.route !== "sessions";
  if (root.hidden) return;
  const { requestTrace, data, traces, current, button, el, div, hint, link } = ctx;
  const key = [data.session?.sessionId, requestTrace].join("/");
  if (key !== currentKey) {
    currentKey = key;
    selectedDay = "";
    showRequest = false;
    history = false;
    size = 80;
  }
  const members = new Map(current?.active.workers.map(w => [w.id, w.name]));
  const steps = paTimeline({ ...data, members }, traces, requestTrace, history);
  const hash = JSON.stringify([key, selectedDay, showRequest, history, data.debug?.enabled, size, steps, data.jobs.map(j => [j.id, j.status, j.report?.outcome])]);
  if (revision === hash && root.firstChild) return;
  revision = hash;
  const opened = new Map([...root.querySelectorAll(".pa-event[open]")].map(n => [n.dataset.key, n]));
  const render = () => renderPaHistory(root, ctx);
  const tab = (text, show) => {
    const b = button("", () => { showRequest = show; render(); }, text);
    b.setAttribute("aria-pressed", String(showRequest === show));
    return b;
  };
  const scope = el("select", "pa-date");
  scope.setAttribute("aria-label", t("主会话范围", "PA session scope"));
  scope.add(new Option(t("当前会话", "Current session"), "current"));
  scope.add(new Option(t("全部会话", "All sessions"), "all"));
  scope.value = history ? "all" : "current";
  scope.onchange = () => { history = scope.value === "all"; selectedDay = ""; size = 80; render(); };
  const head = div("pa-tabs", tab(t("运行轨迹", "Trace"), false), tab(t("最近一轮", "Latest turn"), true),
    div("grow"), !requestTrace && scope, requestTrace && link("sessions", t("返回全部轮次", "Back to all turns")),
    requestTrace && button("link", () => ctx.technical({ traceId: requestTrace }), t("完整链路", "Full trace")));
  const card = div("console-card pa-log");
  root.replaceChildren(head, card);
  if (!steps.length) {
    card.append(div("empty-cell", requestTrace ? t("这条记录不在当前主会话中。", "This record is outside the current PA session.") : t("当前会话还没有记录。", "No records for this session yet.")));
    return;
  }
  if (showRequest) {
    const turn = steps.find(s => s.kind === "model");
    if (!turn) { card.append(div("empty-cell", t("还没有模型请求记录。", "No model requests recorded yet."))); return; }
    const related = steps.filter(s => s.traceId === turn.traceId);
    const input = related.find(s => s.kind === "user" || s.kind === "schedule");
    const report = turn.input === "job.report" && related.find(s => s.kind === "notice" && s.jobId === turn.jobId);
    const advice = related.find(s => s.kind === "advice" && s.spanId === turn.parentSpanId);
    const response = related.find(s => s.kind === "pa" && s.at >= turn.at);
    card.append(div("block-title", el("h2", "", turn.text), hint(day(turn.at) + " " + time(turn.at))),
      div("pa-request", hint(paMetrics(turn.usage) || t("本轮未报告用量", "Usage not reported for this turn")),
        input && el("h3", "", input.kind === "schedule" ? input.source : input.label === "Webhook" ? "Webhook" : t("关联用户消息", "Related user message")), input && el("p", "", input.text),
        report && el("h3", "", t("Worker 回报 · ", "Worker report · ") + turn.jobId), report && el("p", "", report.text),
        advice && el("h3", "", t("影子提醒", "Shadow alert")), advice && el("p", "", advice.text),
        response && el("h3", "", response.quiet ? t("静默回复 · 未通知", "Silent reply · No notification") : t("实际回复", "Actual reply")), response && el("p", "", response.text),
        data.debug && turnPanel(turn.turn, ctx)));
    return;
  }
  const select = el("select", "pa-date");
  select.setAttribute("aria-label",t("筛选主会话日期", "Filter PA session by date"));
  select.add(new Option(t("全部日期", "All dates"), ""));
  for (const date of new Set(steps.map(s => day(s.at)))) select.add(new Option(date, date));
  select.value = selectedDay;
  select.onchange = () => { selectedDay = select.value; size = 80; render(); };
  const rows = selectedDay ? steps.filter(s => day(s.at) === selectedDay) : steps;
  const count = kind => rows.filter(s => s.kind === kind).length;
  card.append(div("block-title", el("h2", "", requestTrace ? t("本轮主 Agent 轨迹", "PA trace for this turn") : t("主会话运行轨迹", "PA session trace")),
    div("grow"), select, button("secondary", () => ctx.refresh(), t("刷新", "Refresh"))),
    div("pa-counts", hint(stepCount(`共 ${rows.length} 步`, rows.length)), hint(t("最新在上", "Newest first")), hint(t("消息 ", "Messages ") + count("user")), hint(t("回复 ", "Replies ") + count("pa")),
      count("schedule") > 0 && hint(t("定时 ", "Scheduled ") + count("schedule")),
      hint(t("模型 ", "Model ") + count("model")), hint(t("工具 ", "Tools ") + count("tool")), hint(t("派发 ", "Assignments ") + count("dispatch"))));
  let date;
  for (const step of rows.slice(0, size)) {
    const d = day(step.at);
    if (!selectedDay && d !== date) card.append(div("pa-day", d));
    date = d;
    card.append(entry(ctx, step, opened));
  }
  if (rows.length > size) card.append(button("link pa-more", () => { size += 80; render(); }, t("加载更早的记录", "Load earlier records")));
}
