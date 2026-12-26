import { t as tr, locale } from "./i18n.js";
import { localPath } from "./club-model.js";
import { replyText } from "./panels.js";

export function observationState(settings, online) {
  if (!online) return tr("连接已断开", "Disconnected");
  if (settings?.supported === false) return tr("当前环境不支持", "Unavailable here");
  if (settings?.pendingTrust) return tr("等待信任确认", "Awaiting trust");
  if (!settings?.enabled) return tr("未启用观察", "Observation off");
  if (settings.listening === false) return tr("监听未启动", "Listener offline");
  if (settings.registered === false) return tr("尚未注册 Hook", "Hooks not registered");
  return tr("已启用观察", "Observation on");
}

// Tool output and intermediate assistant messages belong only in the trace.
export function localMessages(events) {
  return events.filter(e => (e.kind === "UserPromptSubmit" && (!e.role || e.role === "user"))
    || (e.kind === "Stop" && (!e.role || e.role === "assistant")));
}

const clock = at => new Date(at).toTimeString().slice(0, 8);
const date = new Intl.DateTimeFormat(locale).format;
const events = new Map([
  ["UserPromptSubmit", ["input", tr("用户", "User")]],
  ["Stop", ["output", tr("最终回复", "Final reply")]],
  ["PreToolUse", ["tool", tr("工具调用", "Tool call")]],
  ["PostToolUse", ["tool", tr("工具结果", "Tool result")]],
  ["PostToolUseFailure", ["tool", tr("工具失败", "Tool failed")]],
  ["PreModelRequest", ["model", tr("模型请求", "Model request")]],
  ["PostModelRequest", ["model", tr("模型完成", "Model finished")]],
  ["ModelStart", ["model", tr("模型请求", "Model request")]],
  ["ModelEnd", ["model", tr("模型完成", "Model finished")]],
  ["SessionStart", ["run", tr("会话启动", "Session start")]],
  ["SessionEnd", ["run", tr("会话结束", "Session end")]],
  ["StopFailure", ["run", tr("轮次失败", "Turn failed")]],
  ["Interrupt", ["run", tr("中断", "Interrupted")]],
]);
const missing = tr("未采集正文", "Content not captured");

export function localView(root, ui) {
  const { el, div, icon, portrait, hint, link, button } = ui;
  const bar = div("shadow-bar");
  const log = div("shadow-log");
  const flow = div("ct-flow");
  const trace = div("club-trace", flow);
  const info = div("shadow-empty");
  log.setAttribute("role", "log");
  log.setAttribute("aria-label", tr("本地会话", "Local session"));
  root.replaceChildren(bar, log, trace, info);
  let state, target, pending, loaded, entries, displayed;

  function message(e) {
    const user = e.kind === "UserPromptSubmit";
    const head = div("shadow-meta", el("strong", "", user ? tr("你", "You") : state.local.name), el("time", "", clock(e.at)));
    const face = user ? div("shadow-source", icon("local")) : portrait(state.local);
    return div("shadow-item " + (user ? "incoming" : "outgoing"), face,
      div("shadow-message", head, e.text ? replyText(e.text) : hint(missing)));
  }

  function step(e) {
    const [type, label] = events.get(e.kind) || [e.tool ? "tool" : "control", tr("事件", "Event")];
    const time = el("time", "", clock(e.at));
    time.title = new Date(e.at).toLocaleString(locale, { hour12: false });
    const body = [e.text, e.detail].filter(Boolean).join("\n");
    const fallback = type === "tool" || type === "model" ? tr("未采集详情", "Details not captured") : type === "run" || type === "control" ? "" : missing;
    const tool = e.tool || (type === "tool" ? tr("工具名未提供", "Tool name unavailable") : "");
    const brief = [tool, body || fallback].filter(Boolean).join(" · ") || e.kind;
    const summary = el("summary", "", time, el("span", "ct-label", label),
      el("span", "ct-preview", brief.slice(0, 180)), icon("down"));
    const entry = el("details", "ct-row ct-" + type, summary,
      div("ct-body", el("strong", "", [e.kind, tool].filter(Boolean).join(" · ")),
        (body || fallback) && el("p", "", body || fallback),
        el("span", "ct-meta", time.title, e.traceId && " · Trace " + e.traceId)));
    if (e.kind.endsWith("Failure")) entry.dataset.phase = "failed";
    entry.dataset.entry = e.id;
    return entry;
  }

  function show(node) {
    for (const pane of [info, log, trace]) pane.hidden = pane !== node;
  }
  function notice(title, description, action) {
    info.replaceChildren(...[portrait(state.local), el("strong", "", title), description && hint(description), action].filter(Boolean));
    show(info);
  }
  function draw() {
    const { local, ctx } = state;
    const { key, tab } = ctx.club;
    const chat = tab === "chat";
    const rows = chat ? localMessages(entries) : entries;
    const reset = displayed !== tab;
    displayed = tab;
    if (!rows.length) {
      notice(chat ? tr("尚未采集到对话", "No messages captured") : tr("尚未采集到步骤", "No steps captured"),
        chat ? tr("这里只显示用户输入和最终回复。", "Only user prompts and final replies appear here.") : null,
        chat && link(localPath(local.id, key, "trace"), icon("traces"), tr("查看轨迹", "View trace")));
      return;
    }
    const pane = chat ? log : flow;
    const tail = reset || pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48;
    const top = pane.scrollTop;
    const open = new Set([...pane.querySelectorAll("details[open]")].map(n => n.dataset.entry));
    const nodes = [];
    let day;
    for (const row of rows) {
      if (day !== date(row.at)) {
        day = date(row.at);
        nodes.push(div("shadow-date", day));
      }
      const node = chat ? message(row) : step(row);
      if (!chat && open.has(row.id)) node.open = true;
      nodes.push(node);
    }
    show(chat ? log : trace);
    pane.replaceChildren(...nodes);
    pane.scrollTop = tail ? pane.scrollHeight : top;
  }

  // Keep only the selected transcript. A reply to a previous request must
  // never replace another session, even if the two harnesses reused an ID.
  function version() {
    const { ctx, activity, local } = state;
    const last = ctx.traces.findLast(e => e.actor === "external" && e.runtime === local.id && e.sessionId === ctx.club.key);
    return [activity?.updatedAt, last?.id, ctx.online].join("/");
  }
  async function load() {
    const stamp = version();
    const controller = pending = new AbortController();
    if (!entries) notice(tr("正在读取会话…", "Loading session…"));
    try {
      const query = new URLSearchParams({ runtime: state.local.id, sessionId: state.ctx.club.key });
      const response = await fetch("/api/local?" + query, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (!response.ok) throw new Error();
      const rows = await response.json();
      if (pending !== controller) return;
      entries = rows.sort((a,b) => a.at - b.at);
      draw();
    } catch {
      if (pending !== controller) return;
      entries = undefined;
      notice(tr("未能读取本地会话", "Could not load the local session"), null,
        button("link", load, icon("refresh"), tr("重试", "Retry")));
    } finally {
      if (pending === controller) {
        pending = undefined;
        loaded = stamp;
        if (version() !== stamp) void load();
      }
    }
  }

  return next => {
    const key = next?.ctx.club.key;
    const settings = next?.local.settings;
    const id = next && JSON.stringify([next.local.id, key, settings?.workspace, settings?.enabled, settings?.listening]);
    if (target !== id) {
      pending?.abort();
      pending = loaded = entries = displayed = undefined;
      target = id;
      log.replaceChildren();
      flow.replaceChildren();
    }
    state = next;
    if (!state) return;
    const { local, activity, ctx } = state;
    bar.hidden = !key || settings?.enabled === false || settings?.listening === false;
    if (bar.hidden) {
      const active = settings?.enabled && settings.listening !== false && !settings.pendingTrust && settings.registered !== false;
      notice(key ? tr("此会话暂不可用", "Session unavailable") : tr("还没有本地会话", "No local sessions yet"),
        active ? tr("照常新开会话，收到的活动会自动显示在这里。", "Start a session as usual. New activity will appear here automatically.")
          : tr("请在观察设置里查看支持情况和启用步骤。", "Check Observation for availability and setup instructions."),
        link("observation", icon("tune"), tr("观察设置", "Observation settings")));
      return;
    }
    const folder = activity?.workspace;
    const label = [folder, key].filter(Boolean).join(" · ");
    if (bar.title !== label) {
      bar.title = label;
      bar.replaceChildren(icon("local"), el("span", "excerpt", folder || key), hint(folder ? key : tr("本地会话", "Local session")));
    }
    if (entries && displayed !== ctx.club.tab) draw();
    if (!pending && loaded !== version()) void load();
  };
}
