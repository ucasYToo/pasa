import { t as tr } from "./i18n.js";
import { roleAvatar } from "./avatars.js";
import { clubRequest, displayId } from "./club-model.js";
import { debugRequest } from "./club-debug.js";
import { replyText } from "./panels.js";

const names = {
  observe: tr("同步消息", "Message copy"), consult: tr("PA 咨询", "PA request"), start: tr("任务开始", "Task started"), review: tr("任务复核", "Task review"),
  heartbeat: tr("心跳巡查", "Heartbeat"), daily: tr("记忆整理", "Memory review"),
};
const states = { running: tr("处理中…", "Processing…"), failed: tr("本轮处理失败", "Turn failed"), interrupted: tr("本轮中断", "Turn interrupted") };
const clock = at => new Date(at).toTimeString().slice(0, 8);
const date = at => new Date(at).toLocaleDateString("sv-SE");

// Translate only host-generated review labels. Keep the original messages in traces.
export function shadowInput(turn) {
  if (turn.kind !== "daily") return turn;
  const { header, input } = turn;
  if (header === "Pasa 日结 · Shadow" && input === "核对并整理交班记忆") {
    return { header: tr(header, "Pasa daily review · Shadow"), input: tr(input, "Check and prepare the memory handoff") };
  }
  if (header === "Pasa 手动整理 · Shadow" && input === "整理当班记忆，保留当前会话") {
    return { header: tr(header, "Pasa manual review · Shadow"), input: tr(input, "Review this shift and keep the session open") };
  }
  const worker = /^Worker (日结|手动整理) · (.+)$/.exec(header);
  const count = /^整理 (\d+) 条当天笔记$/.exec(input)?.[1];
  if (!worker || !count) return turn;
  return {
    header: worker[1] === "日结" ? tr(header, "Worker daily review · {0}", worker[2]) : tr(header, "Worker manual review · {0}", worker[2]),
    input: count === "1" ? tr(input, "Review 1 note from today") : tr(input, "Review {0} notes from today", count),
  };
}

// Project actual messages, not reconstructed prompts. A synchronized copy does
// not imply inference. Only real Shadow rounds have an associated response.
export function shadowRows(data, traces = [], saved = new Map()) {
  const turns = data.shadowTurns || [];
  const observations = new Set(turns.filter(t => t.kind === "observe").map(t => t.traceId));
  const reviews = new Set(turns.filter(t => t.kind === "review").map(t => t.jobId));
  const jobs = new Map(data.jobs.map(j => [j.id, j]));
  const rows = [];
  function pair(t) {
    const ref = { traceId: t.traceId, spanId: t.spanId, jobId: t.jobId, workerId: jobs.get(t.jobId)?.workerId };
    const request = t.kind === "observe" ? clubRequest(t.input) : null;
    const { header, input } = shadowInput(t);
    rows.push({ ...ref, at: t.at, kind: t.kind, title: names[t.kind], source: header, replay: t.replay,
      text: request?.text || input, member: request?.member });
    const label = states[t.status] || (t.important ? tr("重要提醒", "Important alert") : t.quiet ? tr("静默", "Quiet") :
      t.kind === "consult" ? tr("核实意见", "Verification") : t.kind === "review" ? tr("复核意见", "Review") :
      t.kind === "observe" ? tr("观察意见", "Observation") : t.kind === "daily" ? tr("整理完成", "Review complete") : tr("回应", "Reply"));
    rows.push({ ...ref, at: t.finishedAt ?? t.at, kind: "shadow", title: label, text: t.output,
      state: t.status, important: t.important, quiet: t.quiet, note: t.note });
  }
  for (const t of turns) pair(t);
  // A reload may have discarded the live transcript. Pair the host observation
  // with its own runtime turn, never with a sibling PA or Worker span.
  const turnsByParent = new Map();
  const historical = new Map();
  const archived = [];
  for (const e of traces) {
    if (e.actor !== "shadow") continue;
    if (e.operation === "runtime.turn" && e.phase === "started") turnsByParent.set(e.parentSpanId, e);
    if (e.operation === "shadow.review" && e.jobId && !reviews.has(e.jobId)) historical.set(e.jobId, e);
    if (e.operation === "shadow.observe" && e.phase !== "started" && !observations.has(e.traceId)) archived.push(e);
  }
  for (const e of archived.slice(-300)) {
    const turn = turnsByParent.get(e.spanId);
    if (!turn || turn.traceId !== e.traceId) continue;
    const ref = { traceId: e.traceId, spanId: turn.spanId, at: turn.occurredAt };
    const detail = saved.get(turn.spanId);
    if (detail) {
      observations.add(e.traceId);
      pair({ ...ref, kind: "observe", replay: true, status: e.phase, finishedAt: e.occurredAt,
        header: detail.header, input: detail.input, ...(e.phase === "completed" && detail) });
    } else {
      rows.push({ ...ref, kind: "history", state: e.phase, title: states[e.phase] || tr("影子已完成观察", "Shadow finished observing") });
    }
  }
  const commands = new Set(data.messages.filter(m => m.role === "user" && /^\/(?!job(?:\s|$))/.test(m.text.trimStart()))
    .map(m => m.traceId));
  for (const m of data.messages) {
    if (!m.traceId || !m.text || !["pa","user"].includes(m.role) || m.status === "pending"
        || m.kind === "system" || commands.has(m.traceId)) continue;
    if (m.role === "user" && observations.has(m.traceId)) continue;
    const request = m.role === "user" && clubRequest(m.text);
    rows.push({ at: m.at, traceId: m.traceId, kind: "copy", title: m.role === "pa" ? tr("PA 回复", "PA reply") : tr("用户消息", "User message"),
      quiet: m.quiet, state: m.status, text: request?.text || m.text });
  }
  for (const m of data.paInputs || []) {
    if (m.kind !== "schedule" || observations.has(m.traceId)) continue;
    rows.push({ at: m.at, traceId: m.traceId, kind: "copy", title: tr("定时消息", "Scheduled message"), text: m.text });
  }

  // A persisted review may be a host fallback. Reconstruct a pair only when
  // the trace confirms Shadow actually received the Worker result.
  for (const [id, review] of historical) {
    const j = jobs.get(id), turn = turnsByParent.get(review.spanId);
    if (!j?.review || !turn || review.traceId !== j.traceId || turn.traceId !== j.traceId || review.phase === "started") continue;
    pair({ kind: "review", jobId: id, traceId: j.traceId, spanId: turn.spanId, at: turn.occurredAt,
      finishedAt: review.occurredAt, status: review.phase, header: tr("历史任务复核", "Past task review"),
      input: j.status === "failed" ? tr("执行出错，没有可用结果", "Run failed. No result available.") : j.output,
      output: review.phase === "completed" ? j.review.text : undefined });
  }
  for (const row of rows) {
    if (row.text && /用户明确保存的记忆：\{|记忆文件（仅作背景资料|本成员当天笔记（任务最终回复|【内部事件】\n\{/.test(row.text))
      row.text = tr("已隐藏运行时回显的内部资料。", "Internal material echoed by the runtime is hidden.");
  }
  return rows.sort((a,b) => a.at - b.at);
}

export function shadowChat(root, ui) {
  const { el, div, link, icon, button, hint, portrait } = ui;
  const log = div("shadow-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-label", tr("影子对话", "Shadow chat"));
  let latest, stamp, showCopies = true, size = 60;
  const saved = new Map();
  let loading = false;
  async function recover(recent) {
    if (loading || !latest.data.debug?.enabled || !latest.online) return;
    const missing = recent.filter(r => r.kind === "history" && !saved.has(r.spanId)
      && r.at > Date.now() - 7 * 86400000).slice(-30);
    if (!missing.length) return;
    loading = true;
    try {
      await Promise.all(missing.map(async ({ traceId, spanId }) => {
        const { turn } = await debugRequest({ action: "observation", traceId, spanId });
        saved.set(spanId, turn);
      }));
    } catch { return; } finally { loading = false; }
    draw();
  }
  const toggle = button("link", () => { showCopies = !showCopies; size = 60; draw(true); });
  const live = button("shadow-latest", () => { log.scrollTop = log.scrollHeight; }, tr("回到最新", "Jump to latest"), icon("down"));
  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 45;
  log.onscroll = () => { live.hidden = atBottom(); };
  live.hidden = true;
  root.replaceChildren(div("shadow-bar", icon("shadow"), el("strong", "", tr("影子对话", "Shadow chat")), hint(tr("只读", "Read only")), div("grow"), toggle), log, live);
  function entry(r) {
    const result = r.kind === "shadow";
    const member = latest.current.active.workers.find(w => w.id === (r.member || r.workerId));
    const path = "shadow-agent/trace/" + encodeURIComponent(r.traceId)
      + (r.spanId ? "/" + encodeURIComponent(r.spanId) : "");
    const trace = r.spanId ? link(path, icon("traces"), tr("轨迹", "Trace")) : null;
    if (r.kind === "history") return div("shadow-archive", icon("shadow"), el("strong", "", r.title),
      hint(latest.data.debug?.enabled && !saved.has(r.spanId) && loading ? tr("正在读取…", "Loading…") : tr("本轮正文不可用", "Turn content unavailable")),
      div("grow"), el("time", "", clock(r.at)), trace);
    const source = r.kind === "start" || (r.kind === "review" && member) ? member?.name :
      r.source?.replace(/ · 同步给影子$/, "").replace("的web消息", "的 Web 消息");
    const label = result ? tr("影子", "Shadow") : r.title;
    const meta = div("shadow-meta", el("strong", "", label),
      result ? el("span", "shadow-outcome", r.title) : source && hint(source),
      r.replay && hint(tr("回放", "Replay")), r.jobId && hint(displayId(r.jobId)), el("time", "", clock(r.at)), trace);
    const text = r.text && replyText(r.text);
    if (r.kind === "copy") {
      const copy = el("details", "shadow-copy", el("summary", "", icon("down"), el("strong", "", r.title),
        el("span", "excerpt grow", r.text), hint(r.state === "failed" ? tr("交付失败", "Delivery failed") : r.quiet ? tr("静默同步", "Quiet copy") : tr("同步", "Synced")), el("time", "", clock(r.at))), text);
      return copy;
    }
    const face = result ? portrait({ avatar: roleAvatar(latest.current.active, "shadow") }) : r.kind === "review" && member ? portrait(member) :
      r.kind === "consult" ? portrait({ avatar: roleAvatar(latest.current.active, "pa") }) :
      div("shadow-source", icon(({ heartbeat:"clock", daily:"memory", start:"tasks" })[r.kind] || "chat"));
    const body = div("shadow-message", meta, text, r.note && div("shadow-note", icon("file"), el("span", "", r.note)));
    const row = div("shadow-item " + (result ? "outgoing" : "incoming"), face, body);
    row.dataset.kind = r.kind;
    if (r.important) row.classList.add("important");
    if (r.quiet && !r.text && !r.note) row.classList.add("quiet");
    if (r.state) row.dataset.state = r.state;
    return row;
  }
  function draw(reset = false) {
    if (!latest.data.debug?.enabled) saved.clear();
    const rows = shadowRows(latest.data, latest.traces, saved).filter(r => showCopies || r.kind !== "copy");
    const recent = rows.slice(-size);
    void recover(recent);
    const key = JSON.stringify([showCopies, rows.length, recent, saved.size, latest.current.revision]);
    if (stamp === key && !reset) return;
    const bottom = reset || !stamp || atBottom();
    const top = log.scrollTop;
    const copies = new Set([...log.querySelectorAll("details[open]")].map(n => n.dataset.id));
    stamp = key;
    toggle.textContent = showCopies ? tr("只看处理轮次", "Show turns only") : tr("显示同步消息", "Show message copies");
    const nodes = [];
    if (rows.length > size) nodes.push(button("link shadow-more", () => {
      const height = log.scrollHeight, offset = log.scrollTop;
      size += 60;
      draw();
      log.scrollTop = offset + log.scrollHeight - height;
    }, tr("加载更早的消息", "Load earlier messages")));
    if (!recent.length) nodes.push(div("shadow-empty", portrait({ avatar: roleAvatar(latest.current.active, "shadow") }), el("strong", "", tr("等待影子的第一轮消息", "Waiting for Shadow’s first message")),
      hint(tr("和 Pasa 对话或触发心跳后，可以在这里看到影子收到的消息和回应。", "Chat with Pasa or trigger a heartbeat to see what Shadow receives and how it responds."))));
    let day;
    for (const row of recent) {
      if (date(row.at) !== day) {
        day = date(row.at);
        nodes.push(div("shadow-date", day));
      }
      const node = entry(row);
      if (row.kind === "copy") {
        node.dataset.id = row.traceId + "/" + row.at;
        node.open = copies.has(node.dataset.id);
      }
      nodes.push(node);
    }
    log.replaceChildren(...nodes);
    log.scrollTop = bottom ? log.scrollHeight : top;
    live.hidden = atBottom();
  }
  return ctx => { latest = ctx; draw(); };
}
