import { t, locale } from "./i18n.js";
import { roleAvatar } from "./avatars.js";
import { channelDestinations } from "./channels.js";
import { requestId } from "./browser-id.js";

const weekdays = ["", t("周一", "Mon"), t("周二", "Tue"), t("周三", "Wed"), t("周四", "Thu"), t("周五", "Fri"), t("周六", "Sat"), t("周日", "Sun")];
const notifications = { auto: t("按需通知", "As needed"), always: t("必须通知", "Always notify"), quiet: t("静默执行", "Silent") };
const basicPrompts = ["留意进行中的任务和近期变化，发现阻塞、风险或需要我决定的事项时提醒我。",
  "Watch active tasks and recent changes. Alert me to blockers, risks and decisions I need to make."];
const basis = t(...basicPrompts);
if (!basicPrompts.includes(basis)) basicPrompts.push(basis);
const example = t("工作日早上九点帮我整理今天的工作重点，每次都通知我。", "Summarize my priorities at 9 AM every weekday and notify me every time.");

export function scheduleLabel({ days, time, intervalMinutes, until }) {
  const ordered = [...days].sort((a, b) => a - b);
  const first = ordered[0], last = ordered.at(-1);
  const repeat = ordered.length === 7 ? t("每天", "Daily") : ordered.length > 1 && last - first + 1 === ordered.length
    ? weekdays[first] + t("至", "–") + weekdays[last] : ordered.map(day => weekdays[day]).join(t("、", ", "));
  return repeat + " " + time + (intervalMinutes ? t(" 至 ", "–") + until + t("，每 ", ", every ") + intervalMinutes + t(" 分钟", " min") : "");
}

function recipientPicker({ el, div, button }, { labels, defaultLabel }, selected) {
  const choices = Array.from(labels, ([value, name]) => {
    const input = Object.assign(el("input"), {
      type: "checkbox", name: "recipients", value, checked: !!selected?.includes(value),
    });
    return el("label", "schedule-repeat", input, el("span", "", name));
  });
  const group = div("schedule-choices", choices);
  const values = () => Array.from(group.querySelectorAll("input:checked"), input => input.value);
  const hint = el("span", "pp-muted");
  const reset = button("pp-link", () => {
    for (const input of group.querySelectorAll("input")) input.checked = false;
    refresh();
  }, t("恢复默认", "Use default"));
  function refresh() {
    const count = values().length;
    hint.textContent = count ? t(`已选 ${count} 个接收人`, "{0} selected", count) : t("跟随默认 · ", "Default · ") + defaultLabel;
    reset.hidden = !count;
  }
  group.onchange = refresh;
  refresh();
  const field = el("fieldset", "schedule-recipients", el("legend", "", t("通知接收人 · 可多选", "Recipients · Select one or more")),
    group, div("schedule-actions", hint, reset));
  return { field, values };
}

function editSchedule(root, ctx, heartbeat, rule, preset) {
  const { el, div, button, updateSchedule, current } = ctx;
  const initial = rule ?? preset;
  const title = heartbeat ? (rule ? t("修改影子心跳", "Edit Shadow heartbeat") : t("新建影子心跳", "New Shadow heartbeat"))
    : (rule ? t("修改定时任务", "Edit scheduled task") : t("新建定时任务", "New scheduled task"));
  const id = rule?.id ?? (heartbeat ? "patrol-" : "task-") + requestId().slice(0, 8);
  const dialog = el("dialog", "schedule-dialog");
  dialog.setAttribute("aria-label", title);
  const origin = location.hash;
  const leave = () => dialog.close();
  window.addEventListener("hashchange", leave, { once: true });
  dialog.onclose = () => {
    window.removeEventListener("hashchange", leave);
    dialog.remove();
    if (origin === "#tasks/heartbeat" && location.hash === origin) history.replaceState(null, "", "#tasks");
  };
  const field = (title, control) => el("label", "schedule-field", title, control);
  const input = (type, value) => Object.assign(el("input", "pp-control"), { type, required: true, value });
  const days = initial?.days ?? [1, 2, 3, 4, 5];
  const week = weekdays.slice(1).map((name, index) => {
    const day = button("pp-secondary", () => {
      day.setAttribute("aria-pressed", String(day.getAttribute("aria-pressed") !== "true"));
    }, name);
    day.setAttribute("aria-pressed", String(days.includes(index + 1)));
    return day;
  });
  const time = input("time", initial?.time ?? "09:00");
  const repeat = Object.assign(el("input"), { type: "checkbox", checked: !!initial?.intervalMinutes });
  const interval = Object.assign(input("number", initial?.intervalMinutes ?? 60), { min: "1", max: "1439" });
  const until = input("time", initial?.until ?? "18:00");
  const range = div("schedule-range", field(t("间隔（分钟）", "Interval (min)"), interval), field(t("结束时间", "End time"), until));
  repeat.onchange = () => { range.hidden = interval.disabled = until.disabled = !repeat.checked; };
  repeat.onchange();

  const prompt = Object.assign(el("textarea", "pp-control"), {
    value: initial?.prompt ?? "", required: true, maxLength: 16_000,
    placeholder: heartbeat ? t("希望影子关注什么，何时需要提醒你？", "What should Shadow look for, and when should it alert you?") : t("例如，整理今天的工作重点，告诉我优先做什么。", "For example, summarize my priorities and tell me what to do first."),
  });
  const mode = el("select", "pp-control");
  if (heartbeat) {
    mode.add(new Option(t("基础巡查", "Basic check"), "basis"));
    mode.add(new Option(t("自定义指令", "Custom prompt"), "custom"));
    mode.value = initial && !basicPrompts.includes(initial.prompt) ? "custom" : "basis";
    const basic = basicPrompts.includes(initial?.prompt) ? initial.prompt : basis;
    let draft = mode.value === "custom" ? prompt.value : "";
    mode.onchange = () => {
      if (mode.value === "basis") draft = prompt.value;
      prompt.readOnly = mode.value === "basis";
      prompt.value = prompt.readOnly ? basic : draft;
    };
    mode.onchange();
  } else {
    for (const [key, name] of Object.entries(notifications)) mode.add(new Option(name, key));
    mode.value = initial?.notification ?? "auto";
  }

  const picker = !heartbeat && recipientPicker(ctx, channelDestinations(current.settings), initial?.recipients);
  const error = el("div", "schedule-error");
  error.setAttribute("role", "alert");
  const save = el("button", "pp-primary", rule ? t("保存修改", "Save changes") : t("创建并启用", "Create and enable"));
  save.type = "submit";
  const form = el("form", "", el("h2", "", title),
    el("span", "pp-muted", heartbeat ? t("定时唤醒影子巡查。需要你关注时，由主 Agent 联系你。", "Wake Shadow on a schedule. PA will contact you if something needs your attention.") : t("按时发给主 Agent。想指定 Worker，直接写在消息里。", "Send a message to PA on a schedule. Name a Worker in the message to request a specific one.")),
    div("schedule-week", week),
    div("schedule-range", field(t("开始时间 · 本机", "Start · host time"), time), field(heartbeat ? t("巡查方式", "Check type") : t("通知建议", "Notifications"), mode)),
    el("label", "schedule-repeat", repeat, t("在当天时段内重复", "Repeat within the daily window")), range,
    field(heartbeat ? t("巡查指令", "Instructions for Shadow") : t("发给主 Agent 的消息", "Message to PA"), prompt),
    picker && picker.field,
    error, div("pp-ops", div("pp-spacer"), button("pp-secondary", () => dialog.close(), t("取消", "Cancel")), save));
  form.onsubmit = async event => {
    event.preventDefault();
    const days = week.flatMap((day, i) => day.getAttribute("aria-pressed") === "true" ? [i + 1] : []);
    if (!days.length) return void (error.textContent = t("请至少选择一天。", "Select at least one day."));
    if (!prompt.value.trim()) return void (error.textContent = t("请写下希望我做的事。", "Enter a task or instructions."));
    if (repeat.checked && until.value <= time.value) return void (error.textContent = t("结束时间需晚于开始时间。", "End time must be after start time."));
    const recipients = picker ? picker.values() : [];
    const next = {
      id, enabled: rule?.enabled ?? true, days, time: time.value, prompt: prompt.value,
      ...(!heartbeat && { notification: mode.value }),
      ...(recipients.length && { recipients }),
      ...(repeat.checked && { intervalMinutes: interval.valueAsNumber, until: until.value }),
    };
    error.textContent = "";
    form.inert = true;
    try {
      if (await updateSchedule({ save: next }, error)) dialog.close();
    } finally { form.inert = false; }
  };
  dialog.append(form);
  // Table rows can refresh while the user is typing.
  root.closest(".pp-panel").append(dialog);
  dialog.showModal();
}

// Keep a removed rule visible until it really stops running. A partial pending
// change can affect just one row while the rest remain editable.
export function scheduleGroups(saved, active) {
  const current = new Map(active.map(r => [r.id, r]));
  const groups = { pa: [], shadow: [] };
  function add(rule, removed) {
    const live = current.get(rule.id);
    const pending = !live || live.enabled !== rule.enabled || live.prompt !== rule.prompt
      || live.notification !== rule.notification || scheduleLabel(live) !== scheduleLabel(rule)
      || JSON.stringify(live.recipients) !== JSON.stringify(rule.recipients);
    const state = removed ? t("重载后移除", "Removed on reload") : pending ? t("待生效", "Pending") : rule.enabled ? t("已启用", "Enabled") : t("已暂停", "Paused");
    const group = rule.notification ? groups.pa : groups.shadow;
    group.push({ rule, removed, state });
    current.delete(rule.id);
  }
  for (const rule of saved) add(rule, false);
  for (const rule of current.values()) add(rule, true);
  return groups;
}

export function renderSchedules(root, ctx, createHeartbeat = false) {
  const { current, loadError, loadSettings, fill, scheduleBusy, updateSchedule, div, el, button, icon, portrait } = ctx;
  const muted = text => el("span", "pp-muted", text);
  if (loadError) {
    root.replaceChildren(div("pp-empty", t("无法读取定时规则", "Could not load schedules"), button("pp-secondary", loadSettings, t("重新读取", "Retry"))));
    return;
  }
  if (!current) return root.replaceChildren(div("pp-empty", t("正在读取定时规则…", "Loading schedules…")));
  const rules = current.settings.schedules;
  if (!rules) return root.replaceChildren(div("pp-empty", t("当前服务不支持定时任务，请检查本地服务版本。", "This version of Pasa does not support schedules. Check the local service version.")));
  const groups = scheduleGroups(rules, current.active.schedules ?? []);
  const { labels, defaultLabel } = channelDestinations(current.settings);
  function row({ rule, removed, state }, heartbeat) {
    const { id, enabled, prompt, notification } = rule;
    const tone = state === t("已启用", "Enabled") ? "green" : state === t("已暂停", "Paused") ? "grey" : "amber";
    const modify = button("pp-link", () => editSchedule(root, ctx, heartbeat, rule), t("修改", "Edit"));
    const toggle = button("pp-link", () => updateSchedule({ id, enabled: !enabled }), enabled ? t("暂停", "Pause") : t("启用", "Enable"));
    const remove = button("pp-link pp-cancel", () => {
      if (confirm(t(`确定删除定时规则「${id}」？`, "Delete schedule “{0}”?", id))) updateSchedule({ id, remove: true });
    }, t("删除", "Delete"));
    modify.disabled = toggle.disabled = remove.disabled = scheduleBusy || removed;
    const actions = div("pp-ops", modify, toggle, remove);
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", t("管理定时规则 ", "Manage schedule ") + id);
    const kind = notification ? notifications[notification] : basicPrompts.includes(prompt) ? t("基础巡查", "Basic check") : t("自定义指令", "Custom prompt");
    const targets = rule.recipients?.map(id => labels.get(id) ?? t("已移除的连接", "Removed connection")).join(t("、", ", "));
    return el("li", "schedule-row",
      div("schedule-time", icon("clock"), el("strong", "grow", scheduleLabel(rule)),
        el("span", "pp-status pp-" + tone, state)),
      el("p", "pp-text", prompt),
      !heartbeat && div("schedule-targets", muted(targets ? t("接收人 · ", "Recipients · ") + targets : t("默认接收人 · ", "Default recipient · ") + defaultLabel)),
      div("schedule-actions", muted(kind + " · " + id), actions));
  }
  function group(items, heartbeat) {
    const title = heartbeat ? t("影子心跳", "Shadow heartbeat") : t("PA 定时任务", "PA schedules");
    const create = button("pp-primary", () => editSchedule(root, ctx, heartbeat), icon("add"),
      heartbeat ? t("新建影子心跳", "New heartbeat") : t("新建定时任务", "New schedule"));
    create.disabled = scheduleBusy;
    const description = heartbeat ? t("定期巡查，发现重要变化再提醒 PA。", "Shadow checks in regularly and alerts PA to important changes.") : t("按时发给 PA，可在指令里指定 Worker。", "Message PA on a schedule. Name a Worker in the prompt if needed.");
    const head = div("schedule-head", portrait({ avatar: roleAvatar(current.active, heartbeat ? "shadow" : "pa") }),
      div("grow", el("h2", "", title, el("span", "pp-num", items.length)), muted(description)), create);
    if (items.length) {
      return div("pp-surface schedule-group", head, el("ul", "schedule-list", items.map(item => row(item, heartbeat))));
    }
    // Template clicks only prefill an editable dialog.
    const preset = heartbeat
      ? { time: "09:00", intervalMinutes: 30, until: "18:00", prompt: basis }
      : { time: "09:00", prompt: t("整理今天的工作重点，告诉我优先做什么。", "Summarize my priorities for today and tell me what to do first."), notification: "always" };
    preset.days = [1, 2, 3, 4, 5];
    const apply = button("schedule-example", () => editSchedule(root, ctx, heartbeat, undefined, preset),
      div("grow", muted(t("从模板开始", "Use a template")), el("strong", "", heartbeat ? t("每半小时巡查进行中的任务", "Check active tasks every 30 minutes") : t("工作日早间简报", "Weekday morning briefing")),
        muted(scheduleLabel(preset))), icon("forward"));
    apply.disabled = scheduleBusy;
    return div("pp-surface schedule-group", head, div("schedule-empty", apply));
  }

  const note = div("schedule-note", icon("clock"), muted(t("按服务本机时间触发，离线期间不补发。", "Uses the Pasa host’s time. Missed runs are skipped.")),
    div("pp-spacer"), button("pp-link", () => fill(example), icon("chat"), t("用对话创建", "Create in chat")));
  const patrol = ctx.data.patrol;
  const shadow = current.active.shadow;
  const files = !shadow?.proactive ? t("未开启", "Off") : shadow.intervalMs ? t("每 ", "Every ") + shadow.intervalMs / 1000 + t(" 秒", " s") : t("仅手动", "Manual only");
  const scan = patrol?.at ? new Date(patrol.at).toLocaleString(locale, { hour12:false }) : t("未记录", "Not recorded");
  const info = (name, value) => div("schedule-metric", muted(name), el("strong", "", value));
  const tracking = div("pp-surface schedule-monitor", div("schedule-time", icon("pulse"), el("h2", "", t("影子观察", "Shadow activity"))),
    info(t("会话巡查", "Session checks"), patrol ? t("每分钟", "Every minute") : t("未开启", "Off")), info(t("最近巡查或唤醒", "Last check or wake-up"), scan),
    info(t("巡查时运行中", "Running at last check"), patrol ? t(patrol.running + " 项", "{0}", patrol.running) : t("未记录", "Not recorded")), info(t("文件检查", "File checks"), files),
    ctx.link("tasks/list", t("查看运行记录", "View run history"), icon("arrow")));
  root.replaceChildren(div("schedule-board", group(groups.pa, false), group(groups.shadow, true)), note, tracking);
  if (createHeartbeat && !scheduleBusy && !root.closest(".pp-panel").querySelector(".schedule-dialog[open]")) {
    editSchedule(root, ctx, true);
  }
}
