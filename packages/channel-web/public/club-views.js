import { t as tr, locale } from "./i18n.js";
import { roleAvatar } from "./avatars.js";
import { shadowChat, shadowInput } from "./shadow-chat.js";
import { clubPath, clubRequest, dayNotes, displayId, localPath, localTitle, workerRef } from "./club-model.js";
import { localView } from "./club-local.js";
import { editMember } from "./crew.js";
import { replyText } from "./panels.js";

export const tabGroup = tab => ({ versions:"memory", today:"memory", preferences:"memory", strategy:"settings" }[tab] || tab);

export function dayNotesLabel(count, time) {
  const entries = count + (count === 1 ? tr(" 条", " entry") : tr(" 条", " entries"));
  return time ? entries + tr(" · 每天 " + time + " 换日（本机）", " · New day at {0} (host time)", time) : entries;
}

export function pinnedMembers(ctx) {
  const { data, runtimeLabel } = ctx;
  const last = data.messages.findLast(m => m.role === "pa" || m.role === "user");
  const latest = data.shadowTurns?.at(-1);
  const observed = ctx.traces?.findLast(e => e.actor === "shadow" && e.operation === "shadow.observe" && e.phase === "completed");
  const brief = [...(latest ? [{ text: latest.output || latest.note || shadowInput(latest).input, at: latest.finishedAt || latest.at }] : []),
    ...(observed && !latest ? [{ text: tr("已完成消息观察", "Message observed"), at: observed.occurredAt }] : []),
    ...(data.shadowNotes || []), ...data.jobs.map(j => j.review).filter(Boolean)]
    .sort((a,b) => b.at - a.at)[0];
  function item(role, name, session, preview, at) {
    const avatar = roleAvatar(ctx.current?.active, role);
    const running = session?.startedAt != null;
    const state = !ctx.online ? tr("连接中", "Connecting") : running ? tr("运行中", "Running") : role === "pa" ? tr("主助手", "Primary agent") : tr("观察与复核", "Observation & review");
    return { role, name, avatar, preview, at, running, queued: session?.queued || 0, state, runtime: role === "shadow" ? ctx.shadowRuntimeLabel : runtimeLabel };
  }
  return [item("pa", "Pasa", data.session,
    (last?.role === "user" && clubRequest(last.text)?.text) || last?.text || tr("和主助手聊聊", "Chat with PA"), last?.at),
    item("shadow", tr("影子", "Shadow"), data.shadowSession,
      brief?.text || tr("同步消息、观察任务、复核结果", "Observes messages and reviews work"), brief?.at || data.shadowInbox?.lastAt)];
}

// Reuse the existing editors and timelines. Each has one persistent mount for all its tabs.
export function createViews(content, ui) {
  const { div, el, link, hint, icon, button } = ui;
  const nav = div("club-subtabs");
  content.append(nav);
  const panes = new Map();
  function add(name, node) {
    node.classList.add("club-pane");
    node.hidden = true;
    panes.set(name, node);
    content.append(node);
    return node;
  }
  for (const node of document.querySelectorAll("[data-club-pane]")) add(node.dataset.clubPane, node);
  const shadow = shadowChat(add("shadow-chat", div("shadow-chat")), ui);
  const showLocal = localView(add("local", div("club-local shadow-chat")), ui);
  const daily = add("today", div("club-daily"));
  const member = add("member", div("club-member-editor"));
  const find = el("input");
  find.type = "search";
  find.placeholder = tr("搜索对话、任务、回复和工具名", "Search chats, tasks, replies and tools");
  find.setAttribute("aria-label", find.placeholder);
  const results = div("club-hits");
  add("search", div("club-results", div("club-query", icon("search"), find), results));
  let state, last, editorKey, lastNotes, max, shownSearch, sideQuery;
  const drafts = new Map();
  find.oninput = () => { max = 35; showSearch(); };
  function showSearch() {
    const { ctx } = state;
    const q = find.value.trim().toLocaleLowerCase();
    const rows = [];
    function hit(at, href, label, text, extra = "") {
      const value = text?.replace(/\s+/g, " ").trim();
      if (!value) return;
      const pos = value.toLocaleLowerCase().indexOf(q);
      if (pos < 0 && !(label + " " + extra).toLocaleLowerCase().includes(q)) return;
      const start = Math.max(0, pos - 24);
      rows.push({ at, href, label, text: (start ? "…" : "") + value.slice(start, start + 145) });
    }
    for (const m of ctx.data.messages) {
      if (m.role === "worker") continue;
      const text = (m.role === "user" && clubRequest(m.text)?.text) || m.text;
      hit(m.at, m.traceId ? "pa/trace/" + encodeURIComponent(m.traceId) : "pa",
        (ctx.titles[m.role] || m.role) + " · " + (ctx.destinations[m.channel] || "Web"), text, m.traceId);
    }
    for (const note of ctx.data.shadowNotes || []) hit(note.at, "shadow-agent/trace/" + encodeURIComponent(note.traceId), tr("影子笔记", "Shadow notes"), note.text);
    for (const group of state.groups) for (const a of group.sessions) {
      hit(a.updatedAt, localPath(group.id, a.sessionId), group.name + tr(" · 本地会话", " · Local session"),
        localTitle(a), [a.sessionId, a.workspace, group.alias, a.status].join(" "));
    }
    const jobs = new Map();
    for (const j of ctx.data.jobs) {
      const w = ctx.current.active.workers.find(w => w.id === j.workerId);
      const label = [w?.name || workerRef(j.workerId, ctx.data), displayId(j.id)].join(" · ");
      const href = j.workerId ? clubPath(j.workerId, j.id) : "tasks/" + j.id;
      jobs.set(j.id, { label, href });
      hit(j.createdAt, href, label, j.goal, j.id);
      if (j.status === "succeeded") hit(j.updatedAt, href, label + tr(" · 结果", " · Result"), j.output);
      if (j.review) hit(j.review.at, "shadow-agent/trace/" + encodeURIComponent(j.traceId), tr("影子复核 · ", "Shadow review · ") + displayId(j.id), j.review.text);
    }
    if (q) for (const e of ctx.traces) {
      if (!e.toolName || e.phase !== "started") continue;
      const job = jobs.get(e.jobId);
      const href = job ? job.href + "/trace" : e.actor === "shadow" ? "shadow-agent/trace/" + encodeURIComponent(e.traceId) : "traces";
      hit(e.occurredAt, href, (job?.label || e.runtime || tr("轨迹", "Trace")) + tr(" · 工具", " · Tool"), e.toolName);
    }
    rows.sort((a,b) => b.at - a.at);
    const summary = div("club-hit-count", hint(q ? rows.length + tr(" 条匹配", " matches") : tr("最近活动", "Recent activity")), div("grow"), link("traces", tr("按运行时或会话 ID 检索", "Find by runtime or session ID"), icon("arrow")));
    const items = rows.slice(0,max).map(r => link(r.href, div("club-hit-caption", el("strong", "", r.label),
      div("grow"), hint(new Date(r.at).toLocaleString(locale, { hour12: false }))), el("p", "", r.text)));
    results.replaceChildren(summary, ...items);
    if (!rows.length) results.append(div("nothing", icon("search"), tr("没有匹配内容", "No results")));
    if (rows.length > max) results.append(button("link", () => { max += 35; showSearch(); }, tr("更多结果", "More results")));
  }
  function notes(ctx, id) {
    const rows = dayNotes(ctx.data, id);
    const time = ctx.data.dailyMemoryTime;
    const key = JSON.stringify([id, ctx.data.workerDayStart, time, rows.map(j => [j.id, j.updatedAt])]);
    if (lastNotes === key) return;
    lastNotes = key;
    const head = div("club-day-label", icon("clock"), el("strong", "", tr("今天的工作笔记", "Today’s notes")),
      hint(dayNotesLabel(rows.length, time)));
    daily.replaceChildren(head, hint(tr("每项成功任务保留最后一条 Worker 原文。以往结果仍在对应会话里。", "Each successful task keeps the Worker’s final reply. Earlier results remain in their sessions.")));
    if (!rows.length) daily.append(div("nothing", icon("file"), tr("今天还没有任务回报", "No task results today")));
    for (const j of rows) {
      const entry = el("details", "club-note", el("summary", "", icon("down"),
        el("strong", "excerpt grow", j.goal), hint(new Date(j.updatedAt).toLocaleTimeString(locale, { hour12:false }))),
        replyText(j.output), link(clubPath(id, j.id), tr("回到会话 ", "Back to session ") + displayId(j.id), icon("arrow")));
      entry.open = j === rows[0];
      daily.append(entry);
    }
  }
  function showMember(ctx, id) {
    const original = ctx.current.settings.workers.find(w => w.id === id);
    const key = JSON.stringify([original, ctx.current.settings.defaultWorker, ctx.current.revision]);
    if (key === editorKey) return;
    editorKey = key;
    if (!original) { member.replaceChildren(div("nothing", tr("成员已移除，仅保留历史记录", "Worker removed. History is still available."))); return; }
    let editor = drafts.get(id);
    if (!editor || editor.key !== key) {
      const node = div("club-member-card");
      editor = { key, node };
      drafts.set(id, editor);
      node.reset = () => {
        drafts.delete(id);
        editorKey = undefined;
        if (state.worker?.id === id) showMember(state.ctx, id);
      };
      editMember(ctx, original, undefined, node);
    }
    member.replaceChildren(editor.node);
  }
  return next => {
    state = next;
    const { ctx, worker, session, path, query } = next;
    const { role, tab } = ctx.club;
    const group = tabGroup(tab);
    const sub = [];
    let name;
    if (role === "local") name = "local";
    else if (role === "search") name = tab === "trace" ? "sessions" : "search";
    else if (role === "shadow" && tab === "chat") name = "shadow-chat";
    else if (role === "shadow" && tab === "activity") name = "sessions";
    else if (role === "pa" && tab === "chat") name = "chat";
    else if (tab === "trace" && role !== "worker") name = "sessions";
    else if (group === "memory") {
      name = tab === "today" || tab === "preferences" ? tab : "memory";
      sub.push(["memory", role === "shadow" ? tr("影子笔记", "Shadow notes") : tr("记忆文件", "Memory files")]);
      if (role === "pa") sub.push(["preferences", tr("快捷偏好", "Quick preferences")]);
      if (role === "worker") sub.push(["today", tr("当天笔记", "Daily notes")]);
      sub.push(["versions", tr("版本历史", "Version history")]);
      sub.push(["recall", tr("记忆整理", "Memory review"), true]);
    } else if (group === "settings") {
      name = role === "worker" ? "member" : tab === "strategy" ? "shadow" : "prompts";
      if (role !== "worker") {
        sub.push(["settings", tr("头像、运行时与指令", "Avatar, runtime & prompt")]);
        if (role === "shadow") sub.push(["strategy", tr("巡查策略", "Patrol policy")], ["tasks/schedule", tr("心跳任务", "Heartbeats"), true], ["goals", tr("关注与研究", "Watches & research"), true]);
        else sub.push(["settings", tr("工作区与运行时", "Workspace & runtime"), true], ["channels", tr("消息渠道", "Channels"), true]);
      }
    }
    const pane = panes.get(name);
    for (const node of panes.values()) node.hidden = node !== pane;
    if (name !== "local") showLocal(null);
    const key = [role, tab, worker?.id, ctx.club.focus, session?.key].join("/");
    nav.hidden = !sub.length;
    if (key !== last) {
      last = key;
      if (pane) pane.scrollTop = 0;
      nav.replaceChildren(...sub.map(([mode, label, out]) => {
        const a = link(out ? mode : path(mode), label, out && icon("up-right"));
        if (!out && tab === mode) a.setAttribute("aria-current", "page");
        return a;
      }));
      if (name === "search") {
        sideQuery = find.value = query;
        max = 35;
        shownSearch = undefined;
        find.focus({ preventScroll:true });
      }
    }
    if (!pane) return;
    if (name === "local") return showLocal(next);
    if (name === "shadow-chat") return shadow(ctx);
    if (name === "search") {
      const stamp = JSON.stringify([query, ctx.data.messages.at(-1)?.id, ctx.traces.at(-1)?.spanId, ctx.traces.length,
        ctx.data.shadowNotes?.at(-1)?.at, ctx.data.jobs.map(j => [j.id, j.updatedAt, j.review?.at]),
        next.groups.map(g => g.sessions.map(a => [a.sessionId, a.updatedAt]))]);
      if (stamp !== shownSearch) {
        if (sideQuery !== query) { sideQuery = find.value = query; max = 35; }
        shownSearch = stamp;
        showSearch();
      }
    } else if (name === "today") notes(ctx, worker.id);
    else if (name === "member") showMember(ctx, worker.id);
    else if (name === "memory") ctx.renderPane(name, pane, { ...ctx, path, scope: worker ? "worker:" + worker.id : role,
      route: tab === "versions" ? "maintenance" : role === "shadow" ? "notes" : "memory" });
    else ctx.renderPane(name, pane, ctx);
  };
}
