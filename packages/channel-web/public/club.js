import { t as tr, locale } from "./i18n.js";
import { roleAvatar } from "./avatars.js";
import { createViews, pinnedMembers, tabGroup } from "./club-views.js";
import { portrait, editMember } from "./crew.js";
import { observationState } from "./club-local.js";
import { renderClubTrace } from "./club-trace.js";
import { replyText } from "./panels.js";
import {
  clubMembers, clubPath, clubTarget, panePath, sessionDraft, sessionPage, pageSize, clubPlan, clubCommand, clubDirectory,
  clubSubmission, clubRequest, readKey, isUnread, displayId, localGroups, localMatches, localTitle, localPath,
  normalizedJobId, workerMatches, isPack, meshPreview,
} from "./club-model.js";
import { openPicker } from "./directory-picker.js";

const storage = "pasa.club.seen.v1";
function seenJobs() {
  try { return new Set(JSON.parse(localStorage.getItem(storage) || "[]")); }
  catch { return new Set(); }
}
const seen = seenJobs();
const drafts = new Map();
export function hasClubDrafts() {
  for (const draft of drafts.values()) if (draft.text?.trim()) return true;
  return false;
}
export function clubBadge(data) {
  const badge = document.getElementById("club-count");
  const n = data.jobs.filter(j => j.workerId && isUnread(j, seen)).length;
  badge.hidden = !n;
  badge.textContent = n > 99 ? "99+" : String(n);
  badge.title = n + tr(" 项未读结果", " unread results");
}
const when = at => !at ? "" : new Date(at).toDateString() === new Date().toDateString()
  ? new Date(at).toTimeString().slice(0, 5) : new Date(at).toLocaleDateString(locale, { month: "numeric", day: "numeric" });
const preview = value => value?.replace(/\s+/g, " ").slice(0, 110);
const accessLabels = {
  allow: tr("直接允许", "Allowed"), owner: tr("主人审批", "Owner approval"),
  pa: tr("PA 判断", "PA decides"), deny: tr("未授权", "No access"),
};
const replyLabels = {
  allow: tr("直接回复", "Direct replies"), owner: tr("回复需审核", "Owner reviews replies"),
  pa: tr("PA 判断外发", "PA reviews replies"),
};
const nodeState = {
  online: tr("在线", "Online"), offline: tr("离线", "Offline"),
  disabled: tr("已停用", "Disabled"), unknown: tr("状态未知", "Unknown"),
};
function peerView(worker, online) {
  const peer = worker.mesh;
  const status = !online ? nodeState.offline : peer ? nodeState[peer.status] || nodeState.unknown : tr("历史记录", "History");
  if (!peer) return { status, type: tr("跨节点委托", "Mesh delegation") };
  const type = peer.capability === "worker" ? tr("委托", "Delegate") : peer.capability === "draft" ? tr("撰写文件", "Text file") : tr("咨询", "Consult");
  const permission = peer.expired ? tr("已过期", "Expired") : accessLabels[peer.access] || accessLabels.deny;
  const scope = peer.access !== "deny" && !peer.expired && (peer.write ? tr("可写工作区", "Workspace write") : tr("只读", "Read-only"));
  return { status, type, permission, scope, reply: replyLabels[peer.reply] };
}
const drawIfChanged = (root, next) => {
  if (!root.firstChild?.isEqualNode(next)) root.replaceChildren(next);
};
function mount(root, initial) {
  const { el, div, button, link, hint, icon } = initial;
  let ctx, members, selected, session, tab, lead, groups, local, activity;
  const limits = new Map();
  const expanded = new Set(), collapsed = new Set();
  let previous, activeDraft, lastThread, filter = "";
  const labelled = (name, symbol, handler, cls = "club-icon") => {
    const b = button(cls, handler, icon(symbol));
    b.title = name;
    b.setAttribute("aria-label", name);
    return b;
  };
  function manage(member) {
    if (member.runtime === "pack") return ctx.navigate("mesh");
    location.hash = clubPath(member.id, selected?.worker.id === member.id ? session?.key || "new" : undefined, "settings");
  }
  const path = view => panePath(ctx.club.role, view, local?.id ?? selected?.worker.id,
    local ? ctx.club.key : session?.key || "new");
  const folderName = dir => dir?.split(ctx.current.workspaces?.separator || "/").filter(Boolean).at(-1) || dir;
  const add = labelled(tr("新增 Worker", "Add Worker"), "add", () => editMember(ctx), "club-icon club-add");
  const find = el("input");
  find.type = "search";
  find.placeholder = tr("成员或 #编号", "Member or #ID");
  find.title = tr("搜索成员、会话、任务编号或目录", "Find members, sessions, job numbers or folders");
  find.setAttribute("aria-label", find.title);
  const pins = div("club-pins");
  const searchAll = link("club-search", tr("搜全部", "Search all"), icon("up-right"));
  searchAll.title = tr("搜索全部消息与轨迹", "Search messages and traces");
  find.onkeydown = e => {
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const id = normalizedJobId(find.value);
    const job = id && ctx.data.jobs.find(j => j.id === id);
    if (job?.workerId) go(job.workerId, job.id);
    else location.hash = job ? "tasks/" + id : "club-search";
  };
  find.oninput = () => {
    collapsed.clear();
    if (ctx.club.role === "search") render(ctx);
    else sidebar();
  };
  function quickFilter(key, label, description) {
    const b = button("club-filter", () => {
      filter = filter === key ? "" : key;
      collapsed.clear();
      sidebar();
    }, label, el("span"));
    b.title = description;
    return b;
  }
  const activeOnly = quickFilter("active", tr("进行中", "Active"), tr("查看执行、排队或等待 PA 的会话", "Show running, queued and pending sessions"));
  const unreadOnly = quickFilter("unread", tr("未读", "Unread"), tr("只看有未读结果的会话", "Only sessions with unread results"));
  const workerCount = hint("");
  const filters = div("club-directory-label club-worker-label", "Worker", workerCount, div("grow"), activeOnly, unreadOnly);
  const list = div("club-list");
  const manageLink = link("roster", icon("grid"), tr("团队管理", "Manage team"), div("grow"), icon("forward"));
  const aside = el("aside", "club-aside",
    div("club-mast", el("h1", "grow", "Pasa ", el("span", "", "Club")), add),
    div("club-filters", div("club-search", icon("search"), find, searchAll)), pins, filters, list,
    div("club-directory", manageLink));
  const top = div("club-header");
  const log = div("club-log");
  const events = div("club-events");
  const composer = el("form", "club-composer");
  const notice = div("club-notice");
  const content = div("club-view", top, log, events, composer);
  const views = createViews(content, initial);
  const frame = div("club-frame", aside, content);
  matchMedia("(max-width:720px)").addEventListener("change", () => { if (!root.hidden) render(ctx); });
  root.replaceChildren(notice, frame);
  const dots = n => n ? el("span", "club-signals", Array.from({ length: n }, () => el("i"))) : null;
  const count = n => n > 0 ? el("span", "club-unread", n > 99 ? "99+" : n) : null;
  function revealResult(jobId) {
    // Only visible results count as read, including in a long continuation.
    const match = log.querySelector(jobId ? '[data-job="' + jobId + '"]' : "[data-read]");
    match?.scrollIntoView({ block: "start" });
  }
  function go(id, key, view) {
    collapsed.delete(id);
    location.hash = clubPath(id, key, view);
    render({ ...ctx, club: clubTarget(location.hash) }); // Bind the correct draft before focus moves to the composer.
    if (key && key === normalizedJobId(find.value)) revealResult(key);
  }

  function runtimeTag(name, at) {
    const tag = div("club-engine", icon("runtime"), el("span", "excerpt grow", name), at && el("time", "", when(at)));
    tag.title = name;
    return tag;
  }

  function directoryGroup({ id, current, matched, active, avatar, title, engine, line, caption, select, branch, newRow }) {
    const q = find.value.trim();
    const open = !collapsed.has(id) && (current || expanded.has(id) || !!q || !!filter);
    const toggleOpen = () => {
      if (open) { expanded.delete(id); collapsed.add(id); }
      else { expanded.add(id); collapsed.delete(id); }
      sidebar();
    };
    const body = button("club-person", () => {
      if (current && tab === "chat" && matched.length && !q && !filter && !frame.classList.contains("compact-home")) toggleOpen();
      else { collapsed.delete(id); select(); }
    }, title, engine, line);
    body.title = caption;
    const group = div("club-group" + (current ? " chosen" : ""), div("club-person-row", avatar, body));
    if (matched.length) {
      const toggle = labelled(open ? tr("收起会话", "Collapse sessions") : tr("展开会话", "Expand sessions"), "down", toggleOpen, "club-fold");
      toggle.setAttribute("aria-label", toggle.title + " · " + title.firstElementChild.textContent);
      toggle.setAttribute("aria-expanded", String(open));
      group.firstChild.append(toggle);
    }
    if (open && (matched.length || newRow)) {
      const children = div("club-branches");
      const cut = limits.get(id) || pageSize;
      if (newRow) children.append(div("club-branch here", icon("chat"), isPack(id) ? tr("新请求", "New request") : tr("新会话", "New session")));
      for (const t of sessionPage(matched, cut, active)) {
        const row = branch(t);
        row.className = "club-branch";
        if (active === t) row.setAttribute("aria-current", "page");
        children.append(row);
      }
      if (cut < matched.length) children.append(button("club-more", () => {
        limits.set(id, cut + pageSize);
        sidebar();
      }, tr("查看更多 · 余 ", "Show more · ") + (matched.length - cut) + tr(" 个", " left"), icon("down")));
      if (cut > pageSize) children.append(button("club-more", () => {
        limits.delete(id);
        sidebar();
      }, tr("只看最近 5 个", "Show latest 5")));
      group.append(children);
    }
    return group;
  }

  function sidebar() {
    const q = find.value.toLowerCase().trim();
    const exact = normalizedJobId(q);
    const returning = frame.classList.contains("compact-home") && lastThread;
    workerCount.textContent = members.filter(m => !m.retired && m.worker.runtime !== "pack").length;
    activeOnly.setAttribute("aria-pressed", String(filter === "active"));
    unreadOnly.setAttribute("aria-pressed", String(filter === "unread"));
    activeOnly.lastElementChild.textContent = members.reduce((n, m) => n + m.sessions.filter(t => t.active).length, 0);
    unreadOnly.lastElementChild.textContent = members.reduce((n, m) => n + m.unread, 0);
    const pinned = div("club-pinned");
    for (const item of pinnedMembers(ctx)) {
      const recent = (item.role === "pa" && meshPreview(ctx.data.meshInbox, item.at)) || item;
      const face = link(panePath(item.role, "settings"), portrait(item));
      face.className = "club-face";
      face.setAttribute("aria-label", tr("设置 ", "Configure ") + item.name);
      const body = link(panePath(item.role, "chat"),
        div("club-name", el("strong", "excerpt", item.name), item.running && ctx.online && dots(1),
          div("grow"), item.queued > 0 && hint(item.queued + tr(" 条排队", " queued"))),
        runtimeTag(item.runtime, recent.at), div("club-last", el("span", "excerpt grow", preview(recent.preview))));
      body.className = "club-person";
      const active = !returning && ctx.club.role === item.role;
      if (active) body.setAttribute("aria-current", "page");
      pinned.append(div("club-group" + (active ? " chosen" : ""), div("club-person-row", face, body)));
    }
    drawIfChanged(pins, pinned);
    const block = div("club-groups");
    const nodes = new Map();
    for (const member of members) {
      const { worker: w, sessions, unread, running, queued, index, retired } = member;
      const pack = w.runtime === "pack";
      const remote = pack && peerView(w, ctx.online);
      const runtime = pack ? [remote.type, remote.permission].filter(Boolean).join(" · ")
        : retired ? tr("历史成员", "Former Worker") : w.runtime === "inherit" ? ctx.runtimeLabel : ctx.runtimes[w.runtime] || w.runtime;
      const matched = workerMatches(member, runtime, q, filter);
      if (!matched) continue;
      const active = returning && returning.id === w.id ? sessions.find(t => t.key === returning.key) :
        w.id === selected?.worker.id && session;
      const current = w.id === selected?.worker.id || !!active;
      const recent = matched[0];
      const avatar = button("club-face", () => manage(w), portrait(w, index));
      avatar.title = pack ? "Mesh" : retired ? tr("历史成员", "Former Worker") : tr("设置 ", "Configure ") + w.name;
      avatar.setAttribute("aria-label", avatar.title);
      avatar.disabled = retired && !pack;
      const title = div("club-name", el("strong", "excerpt", w.mesh?.title || w.name), dots(ctx.online ? running : 0), div("grow"), count(unread));
      const note = !ctx.online ? tr("离线", "Offline") : queued ? queued + tr(" 项排队", " queued") : retired ? pack ? tr("仅查看", "View only") : tr("已移除", "Removed") : "";
      const line = div("club-last", el("span", "excerpt grow", preview(recent?.preview || w.instructions || tr("还没有会话", "No sessions yet"))), note && hint(note));
      const group = directoryGroup({
        id: w.id, current, matched, active, avatar, title, engine: runtimeTag(runtime, recent?.at), line,
        caption: w.name + " · " + runtime + " · " + running + tr(" 项运行中 · ", " running · ") + queued + tr(" 项排队 · ", " queued · ") + unread + tr(" 项未读", " unread"),
        select: () => go(w.id, exact || (!q && !filter && active?.key) || recent?.key || "new"),
        newRow: current && !active && !retired && !q && !filter,
        branch(t) {
          const job = exact ? t.jobs.find(j => j.id === exact) : t.latest;
          const subject = exact ? job.goal : t.title;
          const row = link(clubPath(w.id, exact || t.key), t.busy && ctx.online ? dots(1) : t.active ? icon("clock") : icon("chat"),
            job && hint(displayId(job.id)), el("span", "excerpt grow", preview(subject)), count(t.unread) || (t.jobs.length > 1 && hint(t.jobs.length + tr(" 轮", " turns"))));
          if (exact) row.onclick = () => { if (location.hash === row.hash) revealResult(exact); };
          row.title = [preview(subject), job?.cwd].filter(Boolean).join("\n");
          return row;
        },
      });
      group.dataset.member = w.id;
      if (!pack) { block.append(group); continue; }
      const id = w.mesh?.nodeId || "archive";
      if (!nodes.has(id)) {
        const title = el("strong", "excerpt grow", w.mesh?.name || tr("其他连接", "Other connections"));
        const marker = el("i", "club-presence" + (ctx.online && w.mesh?.status === "online" ? " online" : ""));
        nodes.set(id, div("club-peer", div("club-peer-label", marker, title, hint(remote.status))));
      }
      nodes.get(id).append(group);
    }
    if (nodes.size) {
      const settings = link("mesh", icon("mesh"), "Mesh");
      settings.title = tr("连接管理", "Connections");
      settings.className = "club-all";
      block.append(div("club-mesh", div("club-directory-label", tr("远程成员", "Remote workers"), div("grow"), settings), ...nodes.values()));
    }
    if (!filter && !exact) {
      const settings = link("observation", icon("tune"), tr("观察设置", "Observation"));
      settings.className = "club-all";
      const section = div("club-locals", div("club-directory-label", tr("本地会话", "Local sessions"), div("grow"), settings));
      for (const runtime of groups) {
        const matched = localMatches(runtime, q);
        if (!matched) continue;
        const active = returning && returning.id === localPath(runtime.id) ? runtime.sessions.find(a => a.sessionId === returning.key) :
          runtime === local && activity;
        const current = runtime === local || !!active;
        const recent = (!q && active) || matched[0];
        const target = localPath(runtime.id, recent?.sessionId);
        const avatar = link(target, portrait(runtime));
        avatar.className = "club-face";
        avatar.setAttribute("aria-label", runtime.name);
        const label = observationState(runtime.settings, ctx.online);
        const title = div("club-name", el("strong", "excerpt", runtime.name), ctx.online && runtime.running > 0 && dots(1),
          div("grow"), hint(when(recent?.updatedAt)));
        const line = div("club-last", el("span", "excerpt grow", label),
          hint(runtime.sessions.length === 1 ? tr("1 个会话", "1 session") : runtime.sessions.length + tr(" 个会话", " sessions")));
        const group = directoryGroup({
          id: localPath(runtime.id), current, matched, active, avatar, title, line,
          caption: runtime.name + " · " + label, select: () => { location.hash = target; },
          branch(a) {
            const row = link(localPath(runtime.id, a.sessionId), el("span", "excerpt grow", preview(localTitle(a))),
              ctx.status(a.status));
            row.title = [a.summary, a.workspace, a.sessionId].filter(Boolean).join("\n");
            return row;
          },
        });
        group.dataset.local = runtime.id;
        section.append(group);
      }
      if (section.childElementCount > 1) block.append(section);
    }
    if (!block.childElementCount) block.append(div("nothing", icon(!q && filter ? "check" : "search"),
      hint(q ? tr("没有找到相关会话", "No matching sessions") : filter === "unread" ? tr("没有未读结果", "No unread results") : tr("暂无进行中的会话", "No active sessions")),
      button("link", () => { filter = find.value = ""; find.oninput(); }, tr("查看全部会话", "Show all sessions"))));
    drawIfChanged(list, block);
  }

  function header() {
    const { role } = ctx.club;
    const search = role === "search";
    const back = link("workers", icon("forward"));
    back.className = "club-back";
    back.setAttribute("aria-label", tr("返回成员列表", "Back to members"));
    const line = div("club-heading", back);
    if (search) {
      line.append(icon("search"), el("strong", "", tr("搜索 Pasa Club", "Search Pasa Club")));
    } else if (local) {
      const settings = link("observation", icon("tune"), tr("观察设置", "Observation"));
      settings.className = "club-create";
      line.append(div("club-face", portrait(local)),
        div("club-identity", div("club-name", el("strong", "excerpt", local.name)),
          hint(tr("只读", "Read only") + " · " + observationState(local.settings, ctx.online))), div("grow"), settings);
    } else {
      const person = selected?.worker || lead;
      const { retired, running, queued } = selected || lead;
      const pack = person.runtime === "pack";
      const face = link(pack ? "mesh" : path("settings"), portrait(person, selected?.index));
      face.className = "club-face";
      face.setAttribute("aria-label", pack ? "Mesh" : tr("设置 ", "Configure ") + person.name);
      if (retired && !pack) face.removeAttribute("href");
      const remote = pack && peerView(person, ctx.online);
      const state = pack ? [remote.type, remote.status, retired && tr("仅查看", "View only")].filter(Boolean).join(" · ") : retired ? tr("历史成员", "Former Worker") : !ctx.online ? tr("已断开", "Disconnected") : running ? (selected ? running + tr(" 项运行中", " running") : tr("运行中", "Running")) : lead?.state || tr("空闲", "Idle");
      const detail = [state, queued && queued + tr(" 项排队", " queued"), selected ? selected.sessions.length + tr(" 个会话", " sessions") : lead.runtime];
      line.append(face, div("club-identity", div("club-name", el("strong", "excerpt", person.name),
        dots(ctx.online ? Number(running) : 0)), hint(detail.filter(Boolean).join(" · "))), div("grow"));
      if (selected) {
        const addSession = button("club-create", () => { go(person.id, "new"); input.focus(); }, icon("add"), pack ? tr("新请求", "New request") : tr("新会话", "New session"));
        addSession.disabled = retired;
        const allJobs = link("tasks/worker/" + encodeURIComponent(person.id), icon("tasks"));
        allJobs.title = tr("查看成员的全部任务", "View all tasks for this Worker");
        allJobs.setAttribute("aria-label", allJobs.title);
        if (pack && retired) {
          const settings = link("mesh", icon("mesh"));
          settings.setAttribute("aria-label", "Mesh");
          line.append(allJobs, settings);
        } else line.append(allJobs, addSession);
      } else {
        const tools = role === "pa" ? link("tasks", icon("clock"), tr("定时任务", "Schedules")) : link("tasks/schedule", icon("clock"), tr("心跳任务", "Heartbeats"));
        tools.className = "club-create";
        line.append(tools);
      }
    }
    const tabs = div("club-tabs");
    const choices = [[search ? tr("全部内容", "All") : tr("对话", "Chat"), "chat", search ? "search" : "chat"],
      [search ? tr("轨迹检索", "Trace search") : tr("轨迹", "Trace"), "trace", "traces"]];
    if (role === "shadow") choices.push([tr("动态", "Activity"), "activity", "pulse"]);
    if (local && !ctx.club.key) choices.pop();
    if (!search && !local) {
      if (!selected?.retired && selected?.worker.runtime !== "pack") choices.push([tr("记忆", "Memory"), "memory", "memory"], [tr("设置", "Settings"), "settings", "tune"]);
    }
    for (const [label, key, sym] of choices) {
      const b = link(path(key), icon(sym), label);
      if (key === "trace" && !local && selected?.worker.runtime !== "pack" && ctx.data.debug?.enabled) {
        const dot = el("i", "trace-recording");
        dot.title = tr("调试模式已开启，输入与输出保留 7 天", "Debug mode is on. Inputs and outputs are kept for 7 days.");
        b.append(dot);
      }
      if (tabGroup(tab) === key) b.setAttribute("aria-current", "page");
      tabs.append(b);
    }
    tabs.append(div("grow"));
    if (activity) tabs.append(ctx.status(activity.status));
    if (session?.latest) {
      const jump = link("tasks/" + session.latest.id, displayId(session.latest.id), ctx.status(ctx.jobProgress(session.latest)), icon("up-right"));
      jump.className = "club-job";
      jump.title = tr("打开任务详情", "Open task details");
      tabs.append(jump);
    }
    const w = selected?.worker;
    let access;
    if (w?.mesh) {
      const { type, permission, scope, reply } = peerView(w, ctx.online);
      access = div("club-peer-access", icon("mesh"), el("span", "", type + " · " + permission),
        scope && el("span", "", scope), el("span", "", reply),
        tab === "trace" && hint(tr("仅显示本机轨迹", "Local trace only")));
    }
    drawIfChanged(top, div(w?.runtime === "pack" ? "club-remote" : "", line, access, tabs));
  }

  const visibleResults = new Set();
  const markViewed = () => {
    if (root.hidden || document.hidden || log.hidden || !visibleResults.size) return;
    let changed = false;
    for (const node of visibleResults) {
      const key = node.dataset.read;
      if (!seen.has(key) && node.isConnected && node.getClientRects().length) { seen.add(key); changed = true; }
    }
    if (!changed) return;
    try {
      const all = seenJobs();
      for (const key of seen) all.add(key);
      localStorage.setItem(storage, JSON.stringify([...all]));
    } catch { /* Read status remains available in this tab. */ }
    clubBadge(ctx.data);
    updateMembers();
    sidebar();
  };
  const watch = new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) {
      if (isIntersecting) visibleResults.add(target);
      else visibleResults.delete(target);
    }
    markViewed();
  });
  document.addEventListener("visibilitychange", markViewed);
  window.addEventListener("storage", event => {
    if (event.key !== storage) return;
    for (const key of seenJobs()) seen.add(key);
    clubBadge(ctx.data);
    if (!root.hidden) { updateMembers(); sidebar(); }
  });

  function welcome() {
    const { worker: w, index } = selected;
    const art = div("club-welcome-art", div("club-loop"), portrait({ avatar: roleAvatar(ctx.current.active, "pa") }), icon("stellar"), portrait(w, index));
    if (w.runtime === "pack") {
      const guidance = selected.retired ? tr("当前无法向对端发送请求。你仍可查看已有会话。", "You can view past sessions while this connection is unavailable.") :
        w.mesh?.capability === "consult" ? tr("对端 PA 可直接答复，也可请获准的成员只读核实共享资料。", "The other PA can answer directly or ask an authorized Worker to check shared material.") :
        w.mesh?.capability === "draft" ? tr("请对端 PA 起草一份文本文件。完成后可在 Mesh 下载。", "Ask the other PA to draft a text file. Download it in Mesh when ready.") :
        tr("对端 PA 会收到委托，安排这位 Worker 执行。结果由你的 PA 带回来。", "The other PA receives the task and assigns this Worker. Your PA brings the result back.");
      return div("club-welcome", art, el("h2", "", w.name), el("p", "", guidance),
        div("club-suggestions", link("mesh", icon("mesh"), "Mesh")));
    }
    const action = button("club-welcome-edit", () => manage(w), icon("pencil"), tr("编辑职责", "Edit role"));
    return div("club-welcome", art, el("h2", "", tr("把任务交给 ", "Assign a task to "), el("span", "", w.name)),
      el("p", "", w.instructions || tr("告诉 Pasa 你希望完成什么。它会先回应你，再安排这位搭档执行。", "Tell Pasa what you need. Pasa will reply first and coordinate the work.")),
      div("club-suggestions", action, link("prompts/worker/" + encodeURIComponent(w.id), icon("file"), tr("启动 Prompt", "Startup prompt")),
        link("tasks/worker/" + encodeURIComponent(w.id), icon("tasks"), tr("过往任务", "Past tasks"))));
  }
  function row(role, label, time, ...children) {
    const worker = role === "worker";
    const w = selected.worker;
    const face = worker ? button("club-face", () => manage(w), portrait(w, selected.index)) :
      link("sessions", portrait({ avatar: roleAvatar(ctx.current.active, "pa") }));
    face.title = worker ? w.runtime === "pack" ? "Mesh" : tr("设置 ", "Configure ") + w.name : tr("主会话", "PA session");
    if (worker) face.disabled = selected.retired && w.runtime !== "pack";
    const meta = div("club-meta", el("strong", "excerpt", worker ? w.name : "Pasa"), el("span", "", label),
      time && el("time", "", when(time)));
    return div("club-row " + role, face, div("club-text", meta, children));
  }
  function turnView({ job, request, reply, remoteStatus }, n, timeline) {
    const turn = div("club-turn");
    const pack = selected.worker.runtime === "pack";
    if (request && (n || !job)) turn.append(div("club-user-text", el("p", "", clubRequest(request.text)?.text || request.text)));
    if (!job) {
      const pending = !reply || reply.status === "pending";
      const queue = ctx.data.session?.queued;
      turn.append(row("pa", pending ? tr("处理中", "Processing") : reply.status === "failed" ? tr("未派发", "Unassigned") : tr("回复", "Reply"), reply?.at,
        pending ? div("club-thinking", dots(1), queue ? tr("主会话还有 ", "PA has ") + queue + tr(" 条消息排队", " messages queued") : tr("Pasa 正在处理…", "Pasa is working on it…")) : replyText(reply.text)));
      return turn;
    }
    turn.dataset.job = job.id;
    const jobLink = link("tasks/" + job.id, displayId(job.id), icon("up-right"));
    const assignment = div("club-assignment", jobLink, el("span", "", job.goal),
      job.etaMinutes && hint(tr("预计 ", "About ") + job.etaMinutes + tr(" 分钟", " min")));
    const webhook = job.externalSource?.kind === "webhook";
    const label = webhook ? "Webhook · " + job.externalSource.name : pack ? tr("跨节点请求", "Mesh request") :
      !job.continueFrom ? tr("派发任务", "Assigned") : job.sessionId ? tr("追加任务", "Follow-up") : tr("追问 ", "Follow up on ") + displayId(job.continueFrom) + tr(" · 新线程", " · New thread");
    turn.append(row("pa", label, reply?.at || job.createdAt,
      reply?.text && replyText(reply.text), assignment));
    const runtime = timeline.findLast(e => e.operation === "runtime.turn")?.runtime || job.runtimeOverride;
    const trace = link(clubPath(selected.worker.id, session.key, "trace"), icon("traces"), tr("轨迹", "Trace"));
    const details = div("club-run-line", ctx.status(job.status), remoteStatus && hint(remoteStatus),
      !pack && runtime && hint(ctx.runtimes[runtime] || runtime), trace);
    if (!pack && job.cwd) {
      const folder = el("span", "club-run-directory", icon("folder"), el("span", "excerpt", folderName(job.cwd)));
      folder.title = job.cwd;
      details.insertBefore(folder, trace);
    }
    const end = timeline.findLast(e => e.operation === "job.execute");
    if (end?.durationMs != null) details.insertBefore(hint(ctx.elapsed(end.durationMs)), trace);
    const running = job.status === "running";
    const progress = running && timeline.findLast(e => e.operation === "tool" && e.toolName);
    const sameReply = pack && job.output && job.output === job.report?.text;
    const block = row("worker", pack ? tr("对端回执", "Peer response") : tr("执行记录", "Execution"), end?.occurredAt, details,
      pack && job.status === "failed" ? link("mesh", tr("查看协作动态", "View Mesh activity"), icon("arrow")) :
      sameReply ? el("details", "club-peer-copy", el("summary", "", tr("与 PA 回复一致 · 查看原文", "Same as PA reply · View original")), replyText(job.output)) :
      job.output ? replyText(job.output) :
      running && pack ? !remoteStatus && div("club-thinking", dots(1), tr("等待对端回执…", "Waiting for a response…")) :
      running ? div("club-thinking", dots(1), progress ? tr("最近工具 · ", "Latest tool · ") + progress.toolName : tr("正在执行任务…", "Working…")) :
      job.status === "interrupted" && link("tasks/" + job.id, tr("任务已中断，查看恢复选项", "Interrupted. View recovery options"), icon("arrow")));
    if (selected.worker.mesh?.capability === "draft" && job.status === "succeeded")
      block.lastElementChild.append(link("mesh", tr("前往 Mesh 下载", "Download in Mesh"), icon("arrow")));
    if (isUnread(job, seen)) block.dataset.read = readKey(job);
    turn.append(block);
    if (job.report?.text) {
      const role = job.externalSource ? tr("本机汇总", "Local summary") : job.report.quiet ? tr("静默记录", "Quiet entry") : job.deliveredAt ? tr("回复你", "Reply to you") : tr("待交付", "Awaiting delivery");
      const delivery = row("pa", role, job.deliveredAt, replyText(job.report.text));
      if (webhook) delivery.append(link("tasks/webhook", tr("查看 Webhook 事件", "View webhook events"), icon("arrow")));
      else if (job.externalSource) delivery.append(link("mesh", tr("查看外发状态", "Check release"), icon("arrow")));
      delivery.classList.add("club-answer");
      turn.append(delivery);
    } else if (job.output && !job.deliveredAt) {
      turn.append(div("club-thinking club-review", portrait({ avatar: roleAvatar(ctx.current.active, "shadow") }), tr("等待 PA 汇总结果…", "Waiting for PA to summarize…")));
    }
    return turn;
  }
  let lastLog;
  function conversation(changed) {
    // Background activity in other sessions must not replace the text the user is reading.
    const timelines = new Map(session?.jobs.map(job => [job.id, { traceId: job.traceId, events: [] }]));
    let lastEvent;
    if (timelines.size) for (const event of ctx.traces) {
      const timeline = timelines.get(event.jobId);
      if (timeline && timeline.traceId === event.traceId && event.actor === "worker") {
        timeline.events.push(event);
        lastEvent = event.id;
      }
    }
    const fingerprint = JSON.stringify([selected.worker.name, selected.worker.avatar, selected.worker.instructions, selected.retired,
      roleAvatar(ctx.current.active, "pa"), roleAvatar(ctx.current.active, "shadow"),
      session?.turns, session?.waiting && ctx.data.session?.queued, lastEvent]);
    if (!changed && lastLog === fingerprint) return;
    lastLog = fingerprint;
    const stick = changed || log.scrollHeight - log.scrollTop - log.clientHeight < 75;
    const oldTop = log.scrollTop;
    const turns = session ? div("club-turns", session.turns.map((turn, n) =>
      turnView(turn, n, timelines.get(turn.job?.id)?.events))) : welcome();
    watch.disconnect();
    visibleResults.clear();
    log.replaceChildren(turns);
    log.scrollTop = stick ? log.scrollHeight : oldTop;
    for (const row of turns.querySelectorAll("[data-read]")) watch.observe(row);
  }

  const input = el("textarea");
  input.rows = 2;
  input.setAttribute("aria-label", tr("交给 PA 的任务", "Task for PA"));
  const select = el("select");
  select.setAttribute("aria-label", tr("本次任务的运行时", "Runtime for this task"));
  const runtime = el("label", "club-runtime", icon("runtime"), select, icon("down"));
  const directory = () => clubDirectory(selected.worker, session?.latest, activeDraft, ctx.data.runtime, ctx.current.workspaces);
  function pickDirectory() {
    const draft = activeDraft;
    const choice = directory();
    if (!choice || choice.locked) return;
    openPicker(ctx, choice.path, ctx.current.workspaces.pa, value => {
      if (draft !== activeDraft || directory()?.locked) return;
      draft.workerCwd = value;
      draft.error = "";
      controls();
    });
  }
  const pick = button("club-cwd-pick", pickDirectory, icon("folder"), el("span", "excerpt"));
  pick.setAttribute("aria-haspopup", "dialog");
  const reset = labelled(tr("恢复成员默认目录", "Restore Worker default folder"), "close", () => {
    delete activeDraft.workerCwd;
    activeDraft.error = "";
    controls();
  }, "club-cwd-reset");
  const bound = button("club-cwd-current", () => {
    bound.setAttribute("aria-expanded", String(bound.getAttribute("aria-expanded") !== "true"));
    controls();
  }, icon("folder"), el("span", "excerpt"));
  const cwd = div("club-cwd", pick, bound, reset);
  function renderDirectory() {
    const choice = directory();
    cwd.hidden = !choice;
    if (!choice) return;
    const { path, locked, workerCwd } = choice;
    const description = locked ? tr("沿用原目录", "Original folder") : workerCwd ? tr("本次工作目录", "Session folder") : tr("默认工作目录", "Default folder");
    cwd.title = path ? description + " · " + path : description;
    cwd.classList.toggle("picked", !!workerCwd);
    pick.hidden = locked;
    bound.hidden = !locked;
    reset.hidden = !workerCwd;
    pick.disabled = reset.disabled = !!activeDraft.sending;
    const control = locked ? bound : pick;
    control.lastElementChild.textContent = folderName(path) || description;
    control.setAttribute("aria-label", (locked ? tr("查看会话目录", "View session folder") : tr("选择本次工作目录", "Select session folder")) + " · " + (path || description));
    if (locked && bound.getAttribute("aria-expanded") === "true") {
      note.textContent = (path ? tr("工作目录 ", "Working directory: ") + path + "。 " : tr("续接沿用原目录。", "Continuing in the original folder. ")) + tr("换目录请开新会话。", "Start a new session to change folders.");
    }
  }
  const action = el("button", "club-send", icon("send"));
  action.type = "submit";
  action.setAttribute("aria-label", tr("发送给 PA", "Send to PA"));
  action.title = tr("发送给 PA · Enter", "Send to PA · Enter");
  const mode = div("club-mode");
  const note = div("club-plan");
  note.id = "club-plan";
  input.setAttribute("aria-describedby", note.id);
  const error = div("club-error");
  error.setAttribute("role", "alert");
  const tools = div("club-tools", portrait({ avatar: roleAvatar(initial.current.active, "pa") }), mode, div("grow"), cwd, runtime, action);
  composer.append(note, div("club-compose-inner", error, input, tools));
  function controls() {
    const w = selected.worker;
    const last = session?.latest;
    const plan = clubPlan(w, last, select.value);
    const name = w.name;
    mode.textContent = plan.label;
    note.textContent = plan.note || "";
    renderDirectory();
    input.placeholder = w.mesh?.capability === "consult" ? tr("请 Pasa 向「" + w.mesh.name + "」咨询…", "Ask Pasa to consult {0}…", w.mesh.name) :
      w.mesh?.capability === "draft" ? tr("告诉 Pasa，需要对方起草什么文件…", "Tell Pasa what file you’d like drafted…") :
      plan.parent ? tr("追加要求，由 PA 交给 ", "Ask Pasa to have ") + name + tr(" 继续…", " continue…") :
      tr("告诉 Pasa，希望 ", "Tell Pasa what ") + name + tr(" 做什么…", " should do…");
    input.disabled = !!activeDraft.sending;
    runtime.hidden = w.runtime === "pack";
    select.disabled = !!w.webSearch || runtime.hidden || input.disabled;
    runtime.title = w.webSearch ? tr("联网查询使用隔离的 Codex 临时会话，不支持临时切换运行时。", "Web searches use isolated Codex sessions. The runtime is fixed.") : tr("临时选择运行时，不改动成员设置", "Choose a runtime for this session only");
    action.disabled = !input.value.trim() || input.disabled || !ctx.online;
    error.textContent = activeDraft.error || "";
  }
  function resize() {
    input.style.height = "auto";
    input.style.height = Math.min(136, Math.max(54, input.scrollHeight)) + "px";
  }
  input.oninput = () => {
    activeDraft.text = input.value;
    activeDraft.error = "";
    resize();
    controls();
  };
  input.onkeydown = e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!action.disabled) composer.requestSubmit();
    }
  };
  select.onchange = () => { activeDraft.runtime = select.value; activeDraft.error = ""; controls(); };
  composer.onsubmit = async e => {
    e.preventDefault();
    if (action.disabled || composer.hidden || !ctx.online || selected?.retired) return;
    const draft = activeDraft;
    const w = selected.worker;
    const command = clubCommand(w, session?.latest, select.value, input.value);
    const request = clubSubmission(command, directory()?.workerCwd, draft.retry);
    draft.sending = true;
    draft.error = "";
    controls();
    try {
      await ctx.postMessage(request.text, request.id, request.workerCwd);
      draft.follow = request.id;
      draft.text = "";
      draft.runtime = "";
      delete draft.workerCwd;
      delete draft.retry;
      if (draft === activeDraft && !root.hidden && !composer.hidden) {
        input.value = select.value = "";
        resize();
      }
    } catch (failure) {
      draft.retry = request;
      draft.error = failure.detail || tr("没有收到提交回执。请检查连接后重试。", "No receipt yet. Check the connection and try again.");
    } finally {
      draft.sending = false;
      if (draft === activeDraft && !root.hidden && !composer.hidden) {
        controls();
        if (!draft.error) input.focus({ preventScroll: true });
      }
      ctx.refresh();
    }
  };

  function renderComposer(changed) {
    composer.hidden = tab !== "chat" || selected.retired;
    if (composer.hidden) return;
    const avatar = roleAvatar(ctx.current.active, "pa");
    if (tools.firstChild.dataset.avatar !== avatar) tools.firstChild.replaceWith(portrait({ avatar }));
    const w = selected.worker;
    const last = session?.latest;
    const target = (last?.canContinue && last.runtimeOverride) || w.runtime;
    const label = target === "inherit" ? ctx.runtimeLabel : ctx.runtimes[target] || target;
    const options = el("select");
    options.add(new Option(w.webSearch ? tr("Codex · 联网", "Codex · Web") : (last?.canContinue ? tr("沿用 · ", "Keep · ") : tr("默认 · ", "Default · ")) + label, ""));
    if (!w.webSearch && w.runtime !== "pack") for (const [id, name] of Object.entries(ctx.runtimes)) {
      if (id === "inherit" || (id.startsWith("fake-") && !ctx.data.runtime?.startsWith("fake-") && !w.runtime.startsWith("fake-"))) continue;
      options.add(new Option(name, id));
    }
    if (select.innerHTML !== options.innerHTML) select.replaceChildren(...options.children);
    if (changed || input.value !== (activeDraft.text || "")) {
      input.value = activeDraft.text || "";
      bound.setAttribute("aria-expanded", "false");
      resize();
    }
    select.value = activeDraft.runtime || "";
    activeDraft.runtime = select.value;
    controls();
  }

  function updateMembers() {
    members = clubMembers(ctx.current.active, ctx.data, seen);
    groups = localGroups(ctx.data);
    const dest = ctx.club;
    tab = dest.tab;
    selected = session = lead = local = activity = undefined;
    if (dest.role === "local") {
      activeDraft = undefined;
      local = groups.find(g => g.id === dest.id);
      activity = dest.key ? local.sessions.find(a => a.sessionId === dest.key) : local.sessions[0];
      if (!dest.key && activity) {
        dest.key = activity.sessionId;
        history.replaceState(null, "", "#" + path(tab));
      }
      return;
    }
    if (dest.role !== "worker") {
      activeDraft = undefined;
      lead = pinnedMembers(ctx).find(p => p.role === dest.role);
      return;
    }
    selected = members.find(entry => entry.worker.id === dest.id);
    if (!selected) {
      history.replaceState(null, "", "#workers");
      ctx.club = clubTarget(location.hash);
      ctx.route = "chat";
      ctx.toast(tr("找不到这位成员，已返回主助手。", "Worker not found. Returned to PA."));
      return updateMembers();
    }
    const key = dest.key;
    const threads = selected.sessions;
    session = !key ? threads[0] : threads.find(t => t.key === key || t.jobs.some(j => j.id === key));
    const follow = key?.startsWith("ask-") && key.slice(4);
    if (follow) session = threads.find(t => t.turns.some(turn => turn.request?.id === follow)) || session;
    const memberId = selected.worker.id;
    activeDraft = sessionDraft(drafts, memberId, session);
    const newRequest = activeDraft.follow;
    if (newRequest) {
      const t = threads.find(t => t.turns.some(turn => turn.request?.id === newRequest));
      if (t) {
        delete activeDraft.follow;
        session = t;
        activeDraft = sessionDraft(drafts, memberId, t);
      }
    }
    if (session && key !== session.key) {
      history.replaceState(null, "", "#" + clubPath(memberId, session.key, tab));
      ctx.club.key = session.key; // replaceState does not emit hashchange. Keep pending → committed selection.
    }
  }
  return context => {
    ctx = context;
    const requested = ctx.club.role === "worker" && normalizedJobId(ctx.club.key);
    updateMembers();
    const compact = ctx.club.home === true && matchMedia("(max-width:720px)").matches;
    frame.classList.toggle("compact-home", compact);
    const identity = JSON.stringify([ctx.club.role, selected?.worker.id || local?.id, session?.key || activity?.sessionId, tab, compact]);
    const changed = previous !== identity;
    previous = identity;
    if (!compact) {
      lastThread = session ? { id: selected.worker.id, key: session.key } :
        activity ? { id: localPath(local.id), key: activity.sessionId } : undefined;
      if (changed && lastThread) collapsed.delete(lastThread.id);
    }
    const alert = ctx.settingsNotice();
    notice.hidden = !alert;
    if (alert) drawIfChanged(notice, alert);
    sidebar();
    header();
    log.hidden = !selected || tab !== "chat";
    events.hidden = !selected || tab !== "trace";
    composer.hidden = true;
    views({ ctx, path, worker: selected?.worker, session, query: find.value, groups, local, activity });
    if (!events.hidden) renderClubTrace(events, ctx, session?.jobs || []);
    if (!log.hidden) {
      renderComposer(changed);
      conversation(changed);
      if (requested && (requested !== session?.key || changed && requested === normalizedJobId(find.value))) revealResult(requested);
      else if (changed && filter === "unread") revealResult();
    }
    if (changed) {
      const target = list.querySelector("[aria-current]") || list.querySelector(".chosen .club-person");
      target?.scrollIntoView({ block: "nearest" });
    }
  };
}

let render;
export function renderClub(root, ctx) {
  if (!ctx.current || !ctx.lastRefresh || ctx.loadError) {
    if (!render) root.replaceChildren(ctx.settingsNotice() || ctx.hint(tr("正在读取成员…", "Loading Workers…")));
    return;
  }
  render ??= mount(root, ctx);
  render(ctx);
}
