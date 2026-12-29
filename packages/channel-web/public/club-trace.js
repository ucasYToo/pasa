import { t as tr, locale } from "./i18n.js";
import { displayId, isPack } from "./club-model.js";
import { turnPanel } from "./club-debug.js";

// The caller supplies one Worker's ordered conversation. A trace alone may include siblings,
// PA model calls and Shadow tools. Join each event to one job and admit only known operations.
const workerOps = new Set(["job.execute", "runtime.turn", "model", "tool"]);
const paOps = new Set(["job.dispatch", "job.resume", "job.cancel", "job.report", "delivery"]);
const measured = n => Number.isFinite(n) && n >= 0;
const units = { inputTokens: tr("输入", "Input"), outputTokens: tr("输出", "Output"), cachedInputTokens: tr("缓存", "Cached"), costUSD: tr("费用", "Cost") };
const phases = {
  queued: tr("排队中", "Queued"), running: tr("运行中", "Running"), started: tr("进行中", "Running"), succeeded: tr("执行结束", "Run finished"), completed: tr("完成", "Done"),
  observed: tr("已记录", "Recorded"), failed: tr("失败", "Failed"), cancelled: tr("已取消", "Cancelled"), interrupted: tr("已中断", "Interrupted"),
};
const outcomes = { done: tr("已完成", "Completed"), partial: tr("部分完成", "Partial"), blocked: tr("遇到阻碍", "Blocked"), unknown: tr("待核实", "Unconfirmed") };
const lanes = { input: tr("输入", "Input"), model: tr("模型", "Model"), tool: tr("工具", "Tool") };
const number = n => measured(n) ? n.toLocaleString(locale, { maximumFractionDigits: 8 }) : "—";
const cost = n => !measured(n) ? "—" : n > 0 && n < 1e-8 ? "< $0.00000001" : "$" + number(n);
const clock = at => measured(at) ? new Date(at).toTimeString().slice(0, 8) : "—";
const timestamp = at => measured(at) ? new Date(at).toLocaleDateString("sv-SE") + " " + clock(at)
  + "." + String(at % 1000).padStart(3, "0") : tr("时间未记录", "Time unavailable");
const short = s => s?.slice(0, 160).replace(/\s+/g, " ").trim();

function fold(records) {
  const spans = new Map();
  for (const e of records.sort((a,b) => a.sequence - b.sequence || a.occurredAt - b.occurredAt)) {
    const span = spans.get(e.spanId);
    if (!span) spans.set(e.spanId, { first: e, last: e });
    else if (span.first.operation === e.operation && span.first.actor === e.actor) span.last = e;
  }
  return spans;
}

function project(job, records, index) {
  const remote = isPack(job.workerId);
  const spans = fold(records);
  const events = [...spans.values()];
  const last = op => events.findLast(s => s.first.operation === op);
  const turns = events.filter(s => s.first.operation === "runtime.turn");
  const nested = new Map(turns.map(s => [s.first.parentSpanId, s]));
  const rows = [];
  function add(kind, title, text, span, extra = {}) {
    const { first, last } = span || {};
    rows.push({
      key: job.id + "/" + kind + "/" + (first?.spanId || ""), kind, title, text, at: first?.occurredAt,
      duration: measured(last?.durationMs) ? last.durationMs : null, state: phases[last?.phase],
      spanId: first?.spanId, parent: first?.parentSpanId, phase: last?.phase, ...extra,
    });
  }
  const dispatch = last("job.dispatch");
  add("input", tr("PA 委托", "PA assignment"), job.goal, dispatch, { at: dispatch?.first.occurredAt ?? job.createdAt });
  for (const span of events) {
    const { first, last } = span;
    const op = first.operation;
    if (op === "job.resume" || op === "job.cancel") {
      add("control", op === "job.resume" ? tr("恢复任务", "Resume task") : tr("取消任务", "Cancel task"), "", span);
    } else if (op === "job.execute" || op === "runtime.turn") {
      if (remote) {
        add("run", "Mesh", tr("跨节点请求 · 含对端处理与等待时间", "Peer request · Processing and wait time"), span);
        continue;
      }
      // A runtime turn nested under an execution is part of that attempt, not another run.
      if (op === "runtime.turn" && spans.get(first.parentSpanId)?.first.operation === "job.execute") continue;
      const turn = (op === "runtime.turn" ? span : nested.get(first.spanId))?.first;
      add("run", tr("Worker 执行", "Worker run"), turn?.runtime || first.runtime || tr("运行时未报告", "No runtime reported"), span,
        { sessionId: turn?.sessionId || job.sessionId });
    } else if (op === "tool") {
      const name = first.toolName ?? last.toolName;
      add("tool", tr("工具", "Tool"), typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(name)
        ? name : tr("工具名未报告", "Unnamed tool"), span);
    } else if (op === "model") {
      const usage = {};
      for (const key of Object.keys(units)) {
        const value = last.usage?.[key] ?? first.usage?.[key];
        if (measured(value)) usage[key] = value;
      }
      add("model", tr("模型", "Model"), first.runtime || tr("运行时未报告", "No runtime reported"), span, { usage });
    }
  }
  if (["succeeded", "failed", "cancelled", "interrupted"].includes(job.status)) {
    const ok = job.status === "succeeded";
    // Never render a raw exception, hidden reasoning, tool arguments or tool return values.
    add("output", remote ? tr("对端回执", "Peer response") : ok ? tr("Worker 输出", "Worker output") : "Worker " + phases[job.status],
      ok ? job.output || tr("未记录输出正文", "Output not recorded") : job.status === "failed" ? tr("执行失败，未保留原始错误详情。", "Execution failed. Raw error details were not retained.") : "",
      null, { at: job.updatedAt, phase: job.status });
  }
  const report = last("job.report"), delivery = last("delivery")?.last;
  if (job.report || report) {
    const state = !job.report ? phases[report.last.phase] : job.report.quiet ? tr("静默 · 未通知", "Quiet · No notification")
      : job.externalSource?.kind === "webhook" ? tr("已汇总 · 去 Webhook 查看处理状态", "Prepared · See Webhook events")
      : job.externalSource ? tr("已汇总 · 去 Mesh 核对外发", "Prepared · Check release in Mesh")
      : measured(job.deliveredAt) ? tr("已送达", "Delivered") : delivery?.phase === "failed" ? tr("交付失败", "Delivery failed") : tr("待交付", "Awaiting delivery");
    add("report", tr("PA 回报", "PA report"), job.report?.text || "", report, {
      at: job.deliveredAt ?? delivery?.occurredAt ?? report?.last.occurredAt,
      outcome: outcomes[job.report?.outcome], state,
    });
  }
  rows.sort((a,b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  // Each attempt has its own runtime span. Never fetch a turn by the surrounding
  // job.execute span or by the session ID shared across resumptions.
  const attempts = turns.map(({ first, last }) => ({
    traceId: first.traceId, spanId: first.spanId, occurredAt: first.occurredAt, phase: last.phase,
  }));
  return { id: job.id, traceId: job.traceId, ...(job.externalSource && job.permission === "readOnly" && { lookup: true }), index, status: phases[job.status], rows, attempts };
}

export function clubRounds(jobs, traces) {
  const byId = new Map(jobs.map(job => [job.id, { job, records: [] }]));
  for (const event of traces) {
    const group = byId.get(event.jobId);
    if (!group || !event.traceId || event.traceId !== group.job.traceId || !event.spanId) continue;
    if ((event.actor === "worker" && (isPack(group.job.workerId) ? event.operation === "job.execute" : workerOps.has(event.operation))) ||
        (event.actor === "pa" && paOps.has(event.operation))) group.records.push(event);
  }
  return [...byId.values()].map(({ job, records }, i) => project(job, records, i + 1));
}

export function clubTotals(rounds) {
  const totals = { model: 0, tool: 0 };
  for (const round of rounds) for (const row of round.rows) {
    if (row.kind === "tool" || row.kind === "model") totals[row.kind]++;
    if (row.kind === "run" && measured(row.duration)) totals.duration = (totals.duration ?? 0) + row.duration;
    for (const [name, value] of Object.entries(row.usage || {})) totals[name] = (totals[name] ?? 0) + value;
  }
  return totals;
}

function createView(initial) {
  const { el, div, icon, elapsed } = initial;
  let ctx = initial, key, version, rounds = [], active;
  const span = (cls, ...parts) => el("span", cls, ...parts);
  const button = (cls, click, ...parts) => Object.assign(el("button", cls, ...parts), { type: "button", onclick: click });
  const stamp = row => row.duration == null ? "" : elapsed(row.duration);
  const usageLine = u => Object.keys(units).map(k => units[k] + " " + (k === "costUSD" ? cost(u[k]) : number(u[k]))).join(" · ");
  const stats = div("ct-stats");
  const map = div("ct-map");
  const labels = div("ct-labels", ...Object.entries(lanes).map(([kind, label]) => span("ct-" + kind, label)));
  const input = Object.assign(el("input"), { type: "search", placeholder: tr("搜索内容、工具或任务编号", "Search text, tools or task IDs") });
  input.setAttribute("aria-label", tr("搜索 Worker 轨迹", "Search Worker trace"));
  const count = span("ct-count");
  count.setAttribute("aria-live", "polite");
  const toggle = button("ct-toggle", () => {
    const entries = [...flow.querySelectorAll(".ct-row")];
    const open = entries.some(node => !node.open);
    for (const node of entries) node.open = open;
    toggleLabel();
  });
  const flow = div("ct-flow");
  const chart = div("ct-chart", labels, map);
  const node = div("club-trace", stats, chart,
    div("ct-actions", el("label", "ct-query", icon("search"), input), count, toggle), flow);
  const details = new Map(), dots = new Map(), headers = new Map();
  const toggleLabel = () => { toggle.textContent = flow.querySelector(".ct-row:not([open])") ? tr("展开步骤", "Expand steps") : tr("收起步骤", "Collapse steps"); };
  flow.addEventListener("toggle", toggleLabel, true);

  function locate(id) {
    const entry = details.get(id)?.node;
    if (!entry || entry.parentNode !== flow) return;
    details.get(active)?.node.classList.remove("ct-selected");
    dots.get(active)?.removeAttribute("aria-current");
    active = id;
    dots.get(id)?.setAttribute("aria-current", "true");
    entry.classList.add("ct-selected");
    entry.open = true;
    entry.firstChild.focus({ preventScroll: true });
    flow.scrollTop += entry.getBoundingClientRect().top - flow.getBoundingClientRect().top - 8;
  }

  function renderMap() {
    const left = map.scrollLeft;
    const focus = map.contains(document.activeElement) && document.activeElement?.dataset?.point;
    dots.clear();
    map.replaceChildren(...rounds.map(round => {
      const points = round.rows.filter(row => Object.hasOwn(lanes, row.kind));
      const group = div("ct-columns");
      group.style.setProperty("--columns", Math.max(5, points.length));
      for (const [i, row] of points.entries()) {
        const b = button("ct-point ct-" + row.kind, () => locate(row.key));
        const label = tr("第 ", "Turn ") + round.index + tr(" 轮 · ", " · ") + clock(row.at) + " · " + lanes[row.kind] + " · " + short(row.text);
        b.title = label;
        b.setAttribute("aria-label", label);
        b.dataset.point = row.key;
        b.style.gridColumn = i + 1;
        b.style.gridRow = Object.keys(lanes).indexOf(row.kind) + 1;
        if (row.key === active) b.setAttribute("aria-current", "true");
        dots.set(row.key, b);
        group.append(b);
      }
      return div("ct-group", span("ct-group-id", tr("第 ", "Turn ") + round.index + tr(" 轮", " turns"), el("code", "", displayId(round.id))), group);
    }));
    map.scrollLeft = left;
    if (focus) dots.get(focus)?.focus({ preventScroll: true });
  }

  function line(row) {
    const time = el("time", "", clock(row.at));
    time.title = timestamp(row.at);
    const preview = row.kind === "model" ? [row.text, ...["inputTokens", "outputTokens"].filter(k => measured(row.usage[k]))
      .map(k => units[k] + " " + number(row.usage[k]))].join(" · ") : short(row.text);
    const summary = el("summary", "", time, span("ct-label", row.title), span("ct-preview", preview),
      span("ct-state", row.state ?? ""), span("ct-time", stamp(row)), icon("down"));
    const body = div("ct-body", row.text && el("p", "", row.text),
      row.usage && span("", usageLine(row.usage)),
      row.kind === "tool" && span("", tr("工具结果仅记录状态，参数和返回正文未采集。", "Only the tool status was recorded. Arguments and output were not collected.")),
      row.kind === "model" && span("", tr("运行时用量事件，未报告具体模型名称。", "The runtime reported usage without a model name.")),
      row.outcome && span("", tr("PA 判断 · ", "PA assessment · ") + row.outcome),
      row.sessionId && span("", tr("运行时会话 · ", "Runtime session · ") + row.sessionId),
      span("ct-meta", timestamp(row.at), row.spanId && "　Span " + row.spanId, row.parent && tr("　父 Span ", " · Parent span ") + row.parent));
    const entry = el("details", "ct-row ct-" + row.kind, summary, body);
    entry.dataset.phase = row.phase || "";
    entry.dataset.entry = row.key;
    if (row.key === active) entry.classList.add("ct-selected");
    return entry;
  }

  function heading(round, previous) {
    const meta = () => [el("strong", "", tr("第 ", "Turn ") + round.index + tr(" 轮", " turns")), el("code", "", displayId(round.id))];
    const node = div("ct-round");
    const panels = new Map();
    if (ctx.data.debug && round.attempts.length) {
      for (const [i, turn] of round.attempts.entries()) {
        const title = span("ct-round-title", ...meta(),
          round.attempts.length > 1 && span("", (round.lookup ? tr("检索步骤 ", "Lookup step ") : tr("尝试 ", "Attempt ")) + (i + 1)),
          span("", phases[turn.phase] || round.status), span("ct-io", tr("输入与输出", "Input & output")));
        const panel = turnPanel(turn, ctx, { title });
        if (previous?.panels.get(turn.spanId)?.open) panel.open = true;
        panels.set(turn.spanId, panel);
        node.append(panel);
      }
    } else {
      node.append(div("ct-round-title", ...meta(), span("", round.status || tr("未记录", "Not recorded"))));
    }
    node.append(button("ct-detail", () => ctx.technical({ traceId: round.traceId, jobId: round.id }), tr("技术事件", "Technical events"), icon("up-right")));
    return { node, panels };
  }

  function paint(searching = false) {
    const q = input.value.trim().toLocaleLowerCase();
    const visible = [];
    let n = 0;
    for (const round of rounds) {
      const show = [];
      for (const row of round.rows) {
        const match = !q || [round.id, displayId(round.id), row.title, row.text, row.state, row.outcome, row.sessionId, row.spanId, clock(row.at)]
          .join(" ").toLocaleLowerCase().includes(q);
        const dot = dots.get(row.key);
        if (dot) dot.disabled = !match;
        if (!match) continue;
        const prior = details.get(row.key);
        const hash = JSON.stringify(row);
        if (prior?.hash !== hash) {
          const next = line(row);
          next.open = prior?.node.open ?? false;
          details.set(row.key, { hash, node: next });
        }
        show.push(details.get(row.key).node);
      }
      if (!show.length) continue;
      n += show.length;
      const header = headers.get(round.id);
      const hash = JSON.stringify([round.status, round.attempts, ctx.data.debug?.enabled]);
      if (header?.hash !== hash) headers.set(round.id, { hash, ...heading(round, header) });
      visible.push(headers.get(round.id).node, ...show);
    }
    count.textContent = (q ? tr("匹配 ", "Found ") : "") + n + tr(" 条", " results");
    toggle.hidden = !n;
    if (!n) visible.push(div("ct-empty", q ? tr("没有匹配的轨迹", "No matching traces") : tr("本会话还没有运行记录", "No runs in this session yet")));
    // Keep unchanged rows and the search control mounted as SSE appends steps.
    const scroll = flow.scrollTop;
    const focused = document.activeElement;
    const focusId = flow.contains(focused) && focused?.parentNode?.dataset?.entry;
    const keep = new Set(visible);
    for (const child of [...flow.children]) if (!keep.has(child)) child.remove();
    for (const [i, child] of visible.entries()) {
      if (flow.children[i] !== child) flow.insertBefore(child, flow.children[i] || null);
    }
    if (focusId && !focused.isConnected) details.get(focusId)?.node.firstChild.focus({ preventScroll: true });
    flow.scrollTop = searching ? 0 : scroll;
    toggleLabel();
  }
  input.oninput = () => paint(true);
  input.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      const first = flow.querySelector(".ct-row");
      if (first) locate(first.dataset.entry);
    }
  };

  return { node, update(next, jobs) {
    ctx = next;
    const identity = JSON.stringify([jobs[0]?.id, jobs[0]?.traceId]);
    if (identity !== key) {
      key = identity;
      input.value = "";
      active = undefined;
      details.clear();
      headers.clear();
      map.scrollLeft = flow.scrollTop = 0;
    }
    const rows = clubRounds(jobs, ctx.traces);
    const remote = isPack(ctx.club?.id);
    const hash = JSON.stringify([rows, ctx.data.debug?.enabled, remote]);
    if (version === hash) return;
    version = hash;
    rounds = rows;
    const total = clubTotals(rounds);
    const metric = (name, value) => span("ct-metric", name, el("strong", "", value));
    chart.hidden = remote;
    if (remote) {
      stats.replaceChildren(metric(tr("请求", "Requests"), rounds.length), metric(tr("本机等待", "Local wait"), total.duration == null ? "—" : elapsed(total.duration)),
        span("", tr("对端模型和工具调用不在本机显示。", "Peer model and tool calls stay on the other node.")));
      stats.title = "";
      dots.clear();
      map.replaceChildren();
    } else {
      stats.replaceChildren(metric(tr("轮次", "Turns"), rounds.length), metric(tr("已报耗时", "Reported time"), total.duration == null ? "—" : elapsed(total.duration)),
        metric(tr("模型记录", "Model events"), total.model), metric(tr("工具调用", "Tool call"), total.tool),
        metric(tr("输入 / 输出", "Input / output"), number(total.inputTokens) + " / " + number(total.outputTokens)),
        metric(tr("缓存", "Cached"), number(total.cachedInputTokens)), metric(tr("费用", "Cost"), cost(total.costUSD)));
      stats.title = tr("只累计 Worker 已报告的执行耗时与用量，缺失项显示 —。", "Totals include only duration and usage reported by the Worker. Missing values appear as —.");
      renderMap();
    }
    paint();
  } };
}

const views = new WeakMap();
export function renderClubTrace(root, ctx, jobs) {
  let view = views.get(root);
  if (!view) {
    view = createView(ctx);
    views.set(root, view);
  }
  if (view.node.parentNode !== root) root.replaceChildren(view.node);
  view.update(ctx, jobs);
}
