import { t as tr, locale } from "./i18n.js";
import { roleAvatar } from "./avatars.js";
import { clubPath, clubRequest, displayId, normalizedJobId, workerRef } from "./club-model.js";
import { activeJobsTable, settingsHint, summarize } from "./admin.js";
import { avatarKey } from "./crew.js";

const clock = at => new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
const cost = n => n == null ? tr("未记录", "unavailable") : n > 0 && n < .0001 ? "< $0.0001" : "$" + Number(n.toFixed(4));
const busy = j => j.status === "running" || j.status === "queued";
const jobPath = j => j.workerId ? clubPath(j.workerId, j.id) : "tasks/" + encodeURIComponent(j.id);

function constellation(ctx) {
  const { data, current, div, el, link, icon, portrait, online } = ctx;
  const active = current?.active;
  const team = active?.workers ?? [];
  const busyIds = new Set(data.jobs.filter(busy).map(j => j.workerId));
  const displayed = team.length <= 4 ? team : [...team]
    .sort((a, b) => Number(busyIds.has(b.id)) - Number(busyIds.has(a.id))).slice(0, 4);
  const pa = data.session;
  const sa = data.shadowSession;
  const pending = data.checks.filter(r => r.status === "pending").length;
  const enabled = active?.shadow.proactive || active?.shadow.reactive || active?.schedules?.some(s => !s.notification && s.enabled);
  const shadowState = sa?.startedAt || data.shadowInbox?.active ? tr("运行中", "Running") : pending ? tr("核实中", "Verifying") :
    sa?.pid ? tr("常驻", "Resident") : !active ? tr("读取中", "Loading") : enabled ? tr("已启用", "Enabled") : tr("已关闭", "Off");
  const paState = pa?.startedAt ? tr("回复中", "Replying") : pa?.sessionId ? tr("空闲", "Idle") : tr("未开始", "Not started");
  const map = div("star-map");
  const count = displayed.length;
  function add(w, name, dest, x, y, role, detail, i = 0) {
    const nameplate = el("span", "nameplate", name);
    const btn = link(dest, div("dock"), portrait(w, i), nameplate);
    btn.className = "satellite " + role;
    btn.dataset.avatar = avatarKey(w, i);
    btn.title = name + " · " + detail;
    btn.style.setProperty("--x", x + "%");
    btn.style.setProperty("--y", y + "%");
    btn.style.setProperty("--phase", -(i + x) / 9 + "s");
    map.append(btn);
  }
  const positions = [
    [], [[78, 46]], [[15, 47], [85, 47]],
    [[14, 25], [19, 68], [85, 47]],
    [[14, 24], [20, 68], [86, 24], [80, 68]],
  ][count];
  add({ avatar: roleAvatar(active, "pa") }, "Pasa", "pa", count === 1 ? 24 : count ? 39 : 35, 43, "captain", paState);
  add({ avatar: roleAvatar(active, "shadow") }, tr("影子", "Shadow"), "shadow-agent", count === 1 ? 52 : count ? 61 : 65, 46, "partner", shadowState);
  displayed.forEach((w, i) => {
    const working = busyIds.has(w.id);
    add(w, w.name, "club/" + encodeURIComponent(w.id), ...positions[i], working ? "operating" : "",
      (working ? tr("处理中", "Processing") : tr("空闲", "Idle")) + " · " + ctx.runtimeName(w), team.indexOf(w));
  });
  const more = team.length - count;
  const status = (to, symbol, name, value) => link(to, icon(symbol), name, el("b", "", online ? value : "—"));
  const hero = div("constellation",
    div("sky-title", el("h2", "", tr("协作空间", "Workspace")), el("span", "sky-dot", online ? tr("服务在线", "Service online") : tr("连接中", "Connecting")), div("grow"),
      link("roster", more ? tr("另有 ", "Plus ") + more + tr(" 位成员", " more") : tr("管理团队", "Manage team"), icon("up-right"))),
    map, div("sky-foot", status("sessions", "chat", tr("主会话", "PA session"), paState),
      status("shadow-session", "shadow", tr("影子", "Shadow"), shadowState), status("tasks/list", "tasks", tr("任务排队", "Queued tasks"), data.jobs.filter(j => j.status === "queued").length),
      status("sessions", "channels", tr("消息排队", "Queued messages"), (pa?.queued ?? 0) + (sa?.queued ?? 0))));
  hero.classList.toggle("offline", !online);
  return hero;
}

function metrics(ctx) {
  const { div, el, hint, link, icon, data, traces } = ctx;
  const { today, days, medianMs, succeeded, costs } = summarize(data, traces);
  const metric = (name, value, dest, note) => link(dest, hint(name), el("b", String(value).length > 5 ? "long-number" : "", value), hint(note));
  const duration = medianMs == null ? "—" : medianMs >= 60000 ? (medianMs / 60000).toFixed(1) + tr(" 分", " min") : medianMs < 1000 ? Math.round(medianMs) + " ms" : ctx.elapsed(medianMs);
  const max = Math.max(1, ...days.flatMap(d => [d.turns, d.jobs]));
  const bar = (cls, n) => {
    const b = el("i", cls);
    b.style.height = (n / max * 100) + "%";
    return b;
  };
  const chart = div("activity-chart", days.map((d, i) => {
    const col = div("day-column", div("day-bars", bar("turn-bar", d.turns), bar("job-bar", d.jobs)), hint(i === 6 ? tr("今天", "Today") : d.label));
    col.tabIndex = 0;
    col.dataset.tip = d.label + "  ·  " + d.turns + tr(" 轮 / ", " turns / ") + d.jobs + tr(" 项", " tasks");
    col.setAttribute("aria-label", col.dataset.tip);
    return col;
  }));
  return div("console-card numbers",
    div("bar", el("h2", "grow", tr("今日概况", "Today at a glance")), link("traces", tr("查看轨迹", "View trace"), icon("up-right"))),
    div("number-row",
      metric(tr("主会话轮数", "PA turns"), today.turns, "sessions", tr("费用 ", "Cost ") + cost(costs.pa)),
      metric(tr("中位耗时", "Median duration"), duration, "sessions", tr("主会话", "PA session")),
      metric(tr("后台任务", "Background tasks"), today.jobs, "tasks/list", tr("费用 ", "Cost ") + cost(costs.worker)),
      metric(tr("执行成功", "Successful runs"), succeeded, "tasks/list", tr("按执行状态", "By execution status"))),
    div("bar chart-title", el("strong", "grow", tr("近 7 天", "Last 7 days")), hint(tr("对话", "Chat")), hint(tr("任务", "Tasks"))), chart);
}

function history(ctx, jobs) {
  const { data, current, el, div, hint, link, icon, portrait } = ctx;
  const messages = data.messages.filter(m => m.role !== "worker").slice(-4).reverse();
  const list = (title, dest, items, empty) => div("console-card activity-list",
    div("bar", el("h2", "grow", title), link(dest, tr("查看全部", "View all"), icon("forward"))),
    items.length ? items : div("nothing", icon(dest === "chat" ? "chat" : "tasks"), hint(empty)));
  const team = current?.active.workers || [];
  const excerpt = s => el("span", "excerpt", s?.replace(/\s+/g, " ").slice(0, 160));
  return div("history-grid", list(tr("最近任务", "Recent tasks"), "tasks/list", jobs.slice(0, 4).map(j => {
    const i = team.findIndex(w => w.id === j.workerId);
    return link(jobPath(j), i < 0 ? icon("bot") : portrait(team[i], i),
      div("grow", excerpt(j.goal), hint([j.id.replace(/^j(?=\d+$)/, "#"), team[i]?.name || workerRef(j.workerId, data)].filter(Boolean).join(" · "))),
      ctx.status(ctx.jobProgress(j)), hint(clock(j.updatedAt)));
  }), tr("还没有结束的任务", "No completed tasks yet")),
  list(tr("近期对话", "Recent chats"), "chat", messages.map(m => {
    const trace = m.traceId && ctx.traces.some(t => t.traceId === m.traceId);
    const pic = m.role === "pa" || m.role === "shadow" ? portrait({ avatar: roleAvatar(current?.active, m.role) }) :
      el("span", "who", ctx.titles[m.role] || m.role);
    const message = ctx.button("recent-message", () => ctx.openChat(m), pic, div("grow", excerpt((m.role === "user" && clubRequest(m.text)?.text) || m.text || tr("正在回复…", "Replying…")),
      hint((ctx.titles[m.role] ?? m.role) + " · " + (m.kind === "schedule" ? tr("定时", "Scheduled") : m.channel === "web" ? "Web" : ctx.destinations[m.channel] || m.channel || tr("本机", "Local")) + (m.quiet ? tr(" · 静默", " · Quiet") : ""))),
      hint(clock(m.at)));
    const inspect = trace && link("sessions/" + encodeURIComponent(m.traceId), icon("traces"));
    if (inspect) {
      inspect.title = tr("查看轨迹", "View trace");
      inspect.setAttribute("aria-label", inspect.title + " · " + clock(m.at));
    }
    return div("recent-chat", message, inspect);
  }), tr("本次启动还没有消息", "No messages since startup")));
}

export function renderOverview(root, ctx) {
  const { data, div, el, icon, link, button } = ctx;
  const recent = data.jobs.filter(j => ["succeeded", "failed", "cancelled"].includes(j.status)).sort((a, b) => b.updatedAt - a.updatedAt);
  const running = [...data.jobs.filter(busy), ...data.activities.filter(a => a.origin === "external" && busy(a))]
    .sort((a, b) => Number(b.status === "running") - Number(a.status === "running"));
  const preview = data.runtime === "fake-echo" && ctx.current?.preview;
  const first = data.bootstrapWorkerId && !data.jobs.some(job => job.workerId === data.bootstrapWorkerId);
  const sample = preview && recent.find(j => j.deliveredAt && j.traceId);
  const start = sample ? div("welcome-strip", icon("traces"),
    div("grow", el("strong", "", tr("离线试用", "Offline preview")),
      el("span", "", tr("看看 PA 如何派活、收到回报并回复你。退出后试用数据会清空。", "Follow the assignment and PA’s reply. The demo resets on exit."))),
    link("sessions/" + encodeURIComponent(sample.traceId), tr("查看轨迹", "View trace"), displayId(sample.id), icon("arrow")))
    : preview ? div("welcome-strip", ctx.portrait({ avatar: roleAvatar(ctx.current?.active, "pa") }),
    div("grow", el("strong", "", tr("离线试用", "Offline preview")),
      el("span", "", tr("用模拟任务看看派活和交付过程。退出服务后试用数据会清空。", "Follow a simulated task from dispatch to delivery. This preview resets when you stop the service."))),
    button("secondary", () => ctx.fill(tr("/job 清点物品：苹果、橘子、葡萄", "/job Count items: tea, juice, water")), tr("试着派活", "Try a task"), icon("arrow")))
    : data.bootstrap && div("welcome-strip", ctx.portrait({ avatar: roleAvatar(ctx.current?.active, "pa") }),
    div("grow", el("strong", "", first ? tr("新搭档就位了", "Your Worker is ready") : data.bootstrapStep === "shadow" ? tr("想什么时候听听进展？", "When would you like an update?") :
      data.bootstrapStep === "worker" ? tr("想邀请什么样的搭档？", "What kind of Worker would you like?") : tr("你好，我是 Pasa。", "Hi, I’m Pasa.")),
      el("span", "", first ? tr("用一条示例试试后台派活，也可以直接说你想做的事。", "Try a sample assignment or tell me what you need.") :
        tr("告诉我你喜欢的沟通方式，一起安排 Worker 和影子的分工。", "Tell me how you like to communicate. We can set up your Workers and Shadow together."))),
    link("chat", first ? tr("去派活", "Try a task") : tr("聊聊设置", "Set up in chat"), icon("arrow")));
  const chat = link("chat", icon("chat"), tr("去对话", "Open chat"));
  chat.className = "secondary";
  const interrupted = data.jobs.filter(j => j.status === "interrupted").sort((a, b) => b.updatedAt - a.updatedAt);
  const recovery = interrupted.length && link("tasks/interrupted", icon("info"),
    div("grow", el("strong", "", tr("有任务中断", "Interrupted work") + " · " + interrupted.length),
      el("span", "excerpt", interrupted[0].goal)),
    tr("查看任务", "Review tasks"), icon("arrow"));
  if (recovery) recovery.className = "recovery-link";
  const active = running.length && div("console-card", div("block-title", el("h2", "", tr("运行与排队", "Running & queued")),
    el("span", "count", running.length), div("grow"), link("tasks/list", tr("全部任务", "All tasks"), icon("arrow"))), activeJobsTable(ctx, running.slice(0, 4)));
  // Keep the stage mounted while new trace events change the counters.
  if (!root.firstChild) root.append(
    div("page-title", el("h1", "grow", tr("运行概览", "Overview")), chat, button("primary", ctx.assign, icon("add"), tr("委托任务", "Assign task"))),
    div("overview-notices"), div("studio-top"), div("overview-feed"));
  const notices = root.querySelector(".overview-notices");
  const noticesNext = [ctx.settingsNotice(), recovery, active, start].filter(Boolean);
  if (notices.childElementCount !== noticesNext.length || noticesNext.some((n, i) => !n.isEqualNode(notices.children[i]))) {
    notices.replaceChildren(...noticesNext);
  }
  notices.hidden = !notices.childElementCount;
  const top = root.querySelector(".studio-top");
  const scene = constellation(ctx);
  if (!top.firstChild) top.append(scene, metrics(ctx));
  else {
    for (const name of [".sky-title", ".star-map", ".sky-foot"]) {
      const old = top.querySelector(name);
      const next = scene.querySelector(name);
      if (!old.isEqualNode(next)) old.replaceWith(next);
    }
    top.firstChild.className = scene.className;
    const next = metrics(ctx);
    if (!top.lastChild.isEqualNode(next)) top.lastChild.replaceWith(next);
  }
  const feed = root.querySelector(".overview-feed");
  const items = start && !recent.length && !data.messages.length ? [] : [history(ctx, recent)];
  feed.hidden = !items.length;
  if (feed.childElementCount !== items.length || items.some((item, i) => !item.isEqualNode(feed.children[i]))) {
    feed.replaceChildren(...items);
  }
}

// Use the same destinations as Club and Tasks. Only search labels and task goals here.
export function jumpEntries({ pages, symbols, data, current }) {
  const nav = { overview: "grid", workers: "bot", tasks: "clock", chat: "chat", roster: "team", "club-search": "search", ...symbols };
  const names = { ...pages,
    "tasks/list": tr("运行记录", "Run history"), "shadow-agent": tr("影子对话", "Shadow chat"),
    "shadow-agent/settings": tr("影子设置", "Shadow settings"), heartbeat: tr("新建影子心跳", "New Shadow heartbeat"),
  };
  const aliases = {
    settings: "settings model effort debug cwd 工作目录 设置 推理强度",
    mesh: "Pack Tailscale LAN discovery peer pair invite approval 网络 审批 局域网 节点 邀请 配对 发现 委托",
    network: "password remote access port host HTTPS proxy 密码 登录 远程访问 代理 监听",
    channels: "IM WeChat Telegram Feishu Lark bot 微信 飞书 消息渠道",
    observation: "hooks 本地任务 采集 Codex Claude DSH DeepSeek", service: "npm autostart start at login 登录自启动 开机自启动 升级 关闭",
    "tasks/list": "history jobs 历史记录 任务列表", tasks: "schedules 定时任务",
    roster: "workers add create 创建 新建 添加", prompts: "PA settings 人格 提示词", "shadow-agent/settings": "prompt 提示词",
    "club-search": "messages sessions 消息 会话", chat: "Pasa 对话",
  };
  const team = current?.active?.workers ?? [];
  const workers = new Map(team.map(w => [w.id, w.name]));
  const entries = [];
  const favorites = ["chat", "tasks/list", "roster", "channels", "observation", "service"];
  function page(to, group) {
    entries.push({ to, title: names[to], group, detail: settingsHint(to), icon: nav[to] || (to === "tasks/list" ? "list" : "shadow"), alias: aliases[to] });
  }
  for (const to of favorites) page(to, tr("常用入口", "Shortcuts"));
  const jobs = [...data.jobs].sort((a, b) => b.updatedAt - a.updatedAt).map(j => ({
    to: jobPath(j), title: j.goal, jobId: j.id, icon: "tasks", group: tr("最近任务", "Recent tasks"),
    detail: [displayId(j.id), workers.get(j.workerId) || workerRef(j.workerId, data)].filter(Boolean).join(" · "),
  }));
  entries.push(...jobs.slice(0, 3));
  team.forEach((worker, index) => entries.push({ to: clubPath(worker.id), title: worker.name, group: "Worker",
    detail: worker.id, worker, index }));
  for (const to of Object.keys(names)) {
    if (!favorites.includes(to)) page(to, settingsHint(to) ? tr("设置", "Settings") : tr("页面", "Pages"));
  }
  return entries.concat(jobs.slice(3));
}

export function findJumps(entries, query) {
  const q = query.trim().toLowerCase();
  const id = normalizedJobId(q);
  if (id) return entries.filter(item => item.jobId === id);
  if (!q) return entries.slice(0, 40);
  const words = q.split(/\s+/);
  const score = item => item.title.toLowerCase() === q || item.to === q ? 0 : item.title.toLowerCase().includes(q) ? 1 : 2;
  return entries.filter(item => {
    const haystack = [item.title, item.to, item.detail, item.alias, item.jobId].join(" ").toLowerCase();
    return words.every(word => haystack.includes(word));
  }).sort((a, b) => score(a) - score(b)).slice(0, 40);
}

export function openJump(ctx) {
  const { el, div, icon, hint, link, button, portrait } = ctx;
  const entries = jumpEntries(ctx);
  const search = el("input");
  search.placeholder = tr("找设置、成员或任务编号…", "Find settings, people or tasks by ID…");
  search.autocomplete = "off";
  search.setAttribute("aria-label", search.placeholder);
  search.setAttribute("role", "combobox");
  search.setAttribute("aria-expanded", "true");
  search.setAttribute("aria-controls", "jump-options");
  search.setAttribute("aria-autocomplete", "list");
  const results = div("jump-results");
  results.id = "jump-options";
  results.setAttribute("role", "listbox");
  const close = button("jump-close", () => dialog.close(), icon("close"));
  close.title = tr("关闭", "Close");
  close.setAttribute("aria-label", close.title);
  const dialog = el("dialog", "studio-dialog jump-dialog",
    div("bar", icon("search"), search, close), results,
    el("footer", "", el("kbd", "", "↑ ↓"), tr("选择", "Select"), el("kbd", "", "Enter"), tr("打开", "Open"),
      el("kbd", "", "Esc"), tr("关闭", "Close")));
  dialog.setAttribute("aria-label", tr("快速查找", "Quick search"));
  let rows, selected;
  function select(next) {
    rows[selected]?.setAttribute("aria-selected", "false");
    selected = next;
    const item = rows[selected];
    if (!item) return search.removeAttribute("aria-activedescendant");
    item.setAttribute("aria-selected", "true");
    search.setAttribute("aria-activedescendant", item.id);
    item.scrollIntoView({ block: "nearest" });
  }
  function update() {
    const list = findJumps(entries, search.value);
    const children = [];
    rows = list.map(({ to, title, group, detail, icon: symbol, worker, index }, i) => {
      if (!search.value.trim() && list[i - 1]?.group !== group) {
        const label = el("strong", "jump-group", group);
        label.setAttribute("aria-hidden", "true");
        children.push(label);
      }
      const caption = detail || (search.value.trim() && group);
      const item = link(to, worker ? portrait(worker, index) : icon(symbol), el("span", "excerpt grow", title), caption && hint(caption));
      item.id = "jump-" + i;
      item.tabIndex = -1;
      item.setAttribute("role", "option");
      item.onclick = () => dialog.close();
      children.push(item);
      return item;
    });
    selected = -1;
    results.replaceChildren(...children.length ? children : [div("nothing", tr("没有匹配项", "No matches"))]);
    results.scrollTop = 0;
    select(0);
  }
  search.oninput = update;
  search.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229 || !rows.length) return;
    if (e.key === "Enter") {
      e.preventDefault();
      rows[selected].click();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      select((selected + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    }
  };
  dialog.onclick = e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  };
  dialog.onclose = () => dialog.remove();
  update();
  document.body.append(dialog);
  dialog.showModal();
}
