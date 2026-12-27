import { t as tr } from "./i18n.js";
import { avatars, cats, themes } from "./avatars.js";
import { modelFields, paRuntime } from "./model-fields.js";
import { directoryField } from "./directory-picker.js";

const defaults = new Map([["general", "sprout"], ["default", "sprout"], ["writer", "fox"], ["code", "pixel"], ["web", "scout"]]);

// Keep the original Worker fallback order independent of Pasa and Shadow.
const workerFaces = avatars.slice(2, 18);

export function avatarKey(worker, index = 0) {
  return avatars.includes(worker.avatar) ? worker.avatar :
    defaults.get(worker.id) || workerFaces[index % workerFaces.length] || "sprout";
}

export function portrait(worker, index) {
  const node = document.createElement("span");
  node.className = "portrait";
  node.dataset.avatar = avatarKey(worker, index);
  const indexInAtlas = avatars.indexOf(node.dataset.avatar);
  if (indexInAtlas >= 18) node.classList.add("crew-extra");
  else if (indexInAtlas >= 6) node.classList.add("crew-plus");
  node.setAttribute("aria-hidden", "true");
  return node;
}

function faceGroup(el, name, caption, items, choose) {
  const options = items.map(({ zh, en }) => {
    const input = el("input");
    input.type = "radio";
    input.name = name;
    input.onchange = () => choose(input.value);
    const image = el("span", "face-image");
    return { input, image, label: el("label", "face-choice", input, image, tr(zh, en)) };
  });
  return {
    group: el("fieldset", name, el("legend", "", caption), options.map(o => o.label)),
    show(keys, selected) {
      options.forEach(({ input, image, label }, i) => {
        const avatar = keys[i];
        input.checked = avatar === selected;
        if (input.value === avatar) return;
        input.value = avatar;
        label.dataset.avatar = avatar;
        image.replaceChildren(portrait({ avatar }));
      });
    },
  };
}

export function avatarEditor({ el, div, hint }, name, initial, onChange, extra) {
  const face = div("member-preview");
  const title = el("strong", "", name);
  const outfit = hint("");
  outfit.setAttribute("aria-live", "polite");
  const header = div("member-identity", face, div("grow", title, outfit), extra);
  const catOptions = faceGroup(el, "face-cats", tr("小猫", "Cat"), cats, choose);
  const themeOptions = faceGroup(el, "face-themes", tr("主题", "Theme"), themes, choose);
  const picker = div("face-picker", catOptions.group, themeOptions.group);
  function choose(key) {
    preview(key);
    onChange(key);
  }
  function preview(key) {
    if (header.dataset.avatar === key) return;
    const theme = themes.find(t => t.keys.includes(key));
    const cat = theme.keys.indexOf(key);
    outfit.textContent = tr(cats[cat].zh, cats[cat].en) + " · " + tr(theme.zh, theme.en);
    catOptions.show(theme.keys, key);
    themeOptions.show(themes.map(t => t.keys[cat]), key);
    face.replaceChildren(portrait({ avatar: key }));
    header.dataset.avatar = key;
  }
  preview(initial);
  return { header, title, picker, preview };
}

const templates = [
  { id: "editor", avatar: "fox", name: tr("文案策划", "Copywriter"), instructions: tr("根据目标读者和发布渠道写作。先给出两个切入角度，再交付一份可发布的正文。事实和引用需要标明依据。", "Write for the intended audience and channel. Suggest two approaches, then provide a publishable draft. Cite sources for facts and quotes.") },
  { id: "reviewer", avatar: "pixel", name: tr("代码审查员", "Code reviewer"), instructions: tr("审查指定变更，重点关注行为回归、边界条件和遗漏的测试。按风险排序，给出文件位置和复现方法。只读审查。", "Review the specified changes for regressions, edge cases and missing tests. Order findings by risk. Include file locations and steps to reproduce. Do not edit files.") },
  { id: "analyst", avatar: "scout", name: tr("数据分析师", "Data analyst"), instructions: tr("分析用户提供的数据，核对指标口径和异常值。给出主要发现、依据和仍需核实的假设，并列出下一步建议。", "Check definitions and outliers in the supplied data. Report key findings, evidence and assumptions to verify. Suggest next steps.") },
  { id: "scribe", avatar: "sprout", name: tr("会议记录员", "Meeting notes"), instructions: tr("将会议材料整理成可执行的纪要。区分决定与讨论，列出待办、负责人和截止日期。缺失的信息标明待确认。", "Turn meeting materials into actionable minutes. Separate decisions from discussion. List tasks, owners and deadlines. Flag missing details.") },
];

export function workerMemoryToggle({ el, div, hint }, worker) {
  const input = el("input");
  input.type = "checkbox";
  input.name = "memoryReview";
  input.disabled = !!worker.webSearch;
  input.checked = !input.disabled && worker.memoryReview !== false;
  input.onchange = () => { worker.memoryReview = input.checked; };
  return el("label", "preference",
    div("grow", el("strong", "", tr("参与记忆整理", "Include in memory reviews")),
      hint(worker.webSearch
        ? tr("公开查询会话不参与记忆整理。", "Public web searches stay out of memory reviews.")
        : tr("定时和手动整理时，影子会使用该成员当天成功任务的最终回复。保存后立即生效。",
          "Shadow uses this Worker’s final replies from successful tasks that day in scheduled and manual reviews. Changes apply on save."))),
    input);
}

export function workerWriteToggle({ el, div, hint }, worker) {
  const input = el("input");
  input.type = "checkbox";
  input.name = "workspaceWrite";
  const label = el("label", "preference",
    div("grow", el("strong", "", tr("允许 Codex 写入工作区并运行测试", "Allow Codex to write to the workspace and run tests")),
      hint(tr("默认只读。开启后，该成员也能在接收授权的 Mesh 委托时修改工作目录中的文件。",
        "Read-only by default. When enabled, this Worker can also edit files in its working directory on authorized Mesh requests."))),
    input);
  input.onchange = () => {
    if (!input.disabled && input.checked) worker.workspaceWrite = true;
    else delete worker.workspaceWrite;
  };
  label.update = () => {
    label.hidden = input.disabled = worker.runtime !== "codex" || !!worker.webSearch;
    if (input.disabled) delete worker.workspaceWrite;
    input.checked = worker.workspaceWrite === true;
  };
  label.update();
  return label;
}

export function editMember(ctx, original, preset, inline) {
  const { current, div, el, button, icon, field, hint, runtimes } = ctx;
  const { workers, defaultWorker } = current.settings;
  const index = original ? workers.indexOf(original) : workers.length;
  const draft = original && ctx.edits.workers.find(w => w.id === original.id);
  const w = original ? { ...original, instructions: draft?.instructions ?? original.instructions } :
    { name: "", id: "worker", runtime: "inherit", cwd: "", instructions: "", timeoutMs: 0, ...preset };
  if (!original) {
    const stem = w.id;
    let count = 1;
    while (workers.some(other => other.id === w.id)) w.id = stem + "-" + ++count;
  }
  const dialog = el("dialog", "studio-dialog member-dialog");
  dialog.setAttribute("aria-label", original ? tr("编辑 Worker", "Edit Worker") : tr("新增 Worker", "Add Worker"));
  const close = () => {
    if (!inline) dialog.close();
    else inline.reset();
  };
  const isDefault = original?.id === defaultWorker;
  const isGeneral = !!original && original.id === current.generalAssistantId;
  const check = el("input");
  check.type = "checkbox";
  check.disabled = check.checked = isDefault;
  const { header, title, picker, preview } = avatarEditor(ctx, w.name || tr("新成员", "New Worker"),
    avatarKey(w, index), key => { w.avatar = key; },
    el("label", "default-check", check, tr("默认成员", "Default")));
  const cwd = w.webSearch ? field(w, "cwd", tr("工作目录", "Working directory"), { disabled: true, placeholder: tr("独立临时目录", "Isolated temporary folder") })
    : directoryField(ctx, w);
  cwd.classList.add("wide-field");
  const models = modelFields("worker", w);
  const write = workerWriteToggle(ctx, w);
  function loadModels() {
    const pa = current.settings.pa;
    if (w.runtime === "inherit") models.update(paRuntime(pa, current.paTemplate), pa);
    else models.update(w.runtime);
  }
  loadModels();
  const advanced = el("details", "member-extra", el("summary", "", tr("超时与续接", "Timeout & resume")),
    div("form-grid", field(w, "timeoutMs", tr("超时（秒）", "Timeout (seconds)"), { min: 0, max: 2147483.647, unit: 1000, info: tr("0 表示不限时", "0 for no limit") })),
    hint(tr("续接旧任务需要保留原 ID、运行时和工作目录。", "To resume, keep the original ID, runtime and working directory available.")));
  const error = div("inline-error");
  error.setAttribute("role", "alert");
  const save = el("button", "primary", original ? tr("保存更改", "Save changes") : tr("创建 Worker", "Create Worker"));
  const remove = original && !isGeneral && workers.length > 1 && button("member-remove", () => {
    if (confirm(tr("移除「", "Remove “") + original.name + tr("」？续接历史任务需要原成员。", "”? Existing tasks need the original Worker to resume.") +
      (isDefault ? tr("将改用第一位剩余成员作为默认。", " The first remaining Worker will become the default.") : ""))) submit(null);
  }, tr("移除成员", "Remove Worker"));
  const x = button("icon-button", close, icon("close"));
  x.setAttribute("aria-label", tr("关闭", "Close"));
  const form = el("form", "member-form",
    !inline && div("bar", el("h2", "grow", original ? tr("编辑 Worker", "Edit Worker") : tr("新增 Worker", "Add Worker")), x),
    header, picker,
    div("form-grid",
      field(w, "name", tr("名称", "Name"), { required: true, placeholder: tr("为这位搭档取个名字", "Name this Worker"), change(value) { title.textContent = value || tr("新成员", "New Worker"); } }),
      field(w, "id", tr("成员 ID", "Worker ID"), { required: true, disabled: isGeneral, pattern: "[A-Za-z0-9._\\-]+", change(value, _, input) {
        cwd.update?.();
        if (!w.avatar) preview(avatarKey(w, index));
        input.setCustomValidity(workers.some(other => other !== original && other.id === value) ? tr("此 ID 已被使用。", "That ID is already taken.") : "");
      } }),
      field(w, "instructions", tr("职责与启动 Prompt", "Role & startup prompt"), { wide: true, multiline: true,
        placeholder: tr("擅长什么、需要怎么做、按什么格式交付。PA 会参考开头 300 字来选择成员。", "Describe expertise, working style and deliverables. PA uses the first 300 characters to match tasks.") }),
      field(w, "runtime", tr("运行时", "Runtime"), { wide: true, choices: w.webSearch ? { codex: runtimes.codex } : runtimes,
        disabled: w.webSearch, change() { write.update(); loadModels(); } }), models, cwd),
    write,
    w.webSearch && hint(tr("每次联网检索使用独立的 Codex 临时会话，查询词会交给搜索服务。追问时会附上前一轮的问题和结果，不注入本地记忆。", "Each web search uses a temporary Codex session. Search providers receive the query. Follow-ups include the previous question and result. Local memory stays out of searches.")),
    workerMemoryToggle(ctx, w),
    draft && draft.instructions !== original.instructions && hint(tr("这里包含启动 Prompt 页尚未保存的改动，将一并保存。", "Includes unsaved startup prompt edits. Saving here applies those too.")),
    advanced, error, div("member-actions", remove, div("grow"), button("secondary", close, inline ? tr("放弃改动", "Discard changes") : tr("取消", "Cancel")), save));
  async function submit(value) {
    if (form.inert) return;
    form.inert = true;
    try {
      await ctx.saveWorker(original, value, check.checked);
      close();
    } catch (e) { error.textContent = e.message; }
    finally { form.inert = false; }
  }
  form.onsubmit = e => { e.preventDefault(); submit(w); };
  form.addEventListener("invalid", e => { if (advanced.contains(e.target)) advanced.open = true; }, true);
  if (inline) {
    inline.replaceChildren(form);
    return;
  }
  dialog.append(form);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  if (!original) form.elements.namedItem("name").focus({ preventScroll: true });
}

export function memberActivity(jobs) {
  const stats = new Map();
  for (const job of jobs) {
    if (!job.workerId) continue;
    const row = stats.get(job.workerId) || { count: 0, running: 0, queued: 0 };
    row.count++;
    if (job.status === "running") row.running++;
    if (job.status === "queued") row.queued++;
    if (!row.recent || job.updatedAt > row.recent.updatedAt) row.recent = job;
    stats.set(job.workerId, row);
  }
  return stats;
}

function card(ctx, member, index, activityForMember = { count: 0 }) {
  const { current, div, el, button, link, icon } = ctx;
  const active = current.active.workers.find(w => w.id === member.id);
  const { count, running, queued, recent } = activityForMember;
  const pending = JSON.stringify(member) !== JSON.stringify(active);
  const label = !ctx.online ? tr("连接中", "Connecting") : running ? running + tr(" 进行中", " running") : queued ? queued + tr(" 排队中", " queued") : pending ? tr("待重载", "Reload pending") : tr("空闲", "Idle");
  const open = () => editMember(ctx, member);
  const stage = button("member-stage", open, div("stage-orbit"), div("stage-disc"), portrait(member, index),
    el("span", "member-status" + (running || queued ? " working" : pending || !ctx.online ? " pending" : ""), label),
    el("span", "member-pencil", icon("pencil")));
  stage.setAttribute("aria-label", tr("编辑 ", "Edit ") + member.name + " · " + label);
  if (matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)").matches) {
    stage.onpointermove = event => {
      const rect = stage.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - .5;
      const y = (event.clientY - rect.top) / rect.height - .5;
      stage.style.setProperty("--turn", x * 26 + "deg");
      stage.style.setProperty("--pitch", y * -18 + "deg");
    };
  }
  const title = button("member-title", open, el("strong", "", member.name),
    current.settings.defaultWorker === member.id && el("span", "member-default", icon("crown"), tr("默认", "Default")));
  const intro = el("p", "", member.instructions || tr("暂未设置职责，点击头像添加启动 Prompt。", "Select the avatar to add a startup prompt."));
  intro.title = member.instructions;
  const log = link("tasks/worker/" + encodeURIComponent(member.id), icon("tasks"), count + tr(" 个任务", " tasks"), icon("forward"));
  log.className = "member-jobs";
  const use = button("delegate", () => ctx.navigate("club/" + encodeURIComponent(member.id) + "/new"), tr("委托任务", "Assign task"), icon("up-right"));
  use.disabled = !active;
  use.title = active ? tr("在对话中请 PA 委托给 ", "Ask PA to assign work to ") + active.name : tr("重载配置后可用", "Available after reload");
  const runtime = el("span", "member-runtime", icon("runtime"), member.runtime === "inherit" ? tr("跟随 PA", "Use PA settings") : ctx.runtimeName(member),
    member.workspaceWrite && el("span", "web-cap", tr("可写", "Write")),
    member.webSearch && el("span", "web-cap", tr("联网", "Web")));
  runtime.title = ctx.runtimeName(member);
  const activity = recent && link("tasks/" + encodeURIComponent(recent.id), icon("clock"),
    el("span", "excerpt grow", recent.goal), ctx.status(ctx.jobProgress(recent)));
  if (activity) {
    activity.className = "member-activity";
    activity.title = tr("最近任务 · ", "Latest task · ") + recent.goal;
  }
  const node = el("article", "member-card", stage, div("member-body", title, runtime, intro),
    activity, div("member-foot", log, use));
  node.dataset.avatar = avatarKey(member, index);
  return node;
}

let mode = "grid";
export function renderWorkers(root, ctx) {
  const { div, el, current, icon, hint, button, link, workerId } = ctx;
  if (!current || ctx.loadError) return root.replaceChildren(ctx.settingsNotice() || hint(tr("正在读取成员…", "Loading Workers…")));
  const { workers } = current.settings;
  const key = JSON.stringify([ctx.online, current.revision, current.pending, current.settings.workers, current.active.workers,
    current.settings.defaultWorker, ctx.applying, ctx.data.jobs.map(j => [j.workerId, j.id, j.updatedAt, ctx.jobProgress(j)])]);
  if (root._crewKey !== key || !root.querySelector(".members")) {
    const lastSearch = root.querySelector(".member-search input");
    const search = el("input");
    search.type = "search";
    search.placeholder = tr("搜索成员", "Search Workers");
    search.setAttribute("aria-label", tr("搜索成员", "Search Workers"));
    search.value = lastSearch?.value || "";
    const roster = div("members");
    const activity = memberActivity(ctx.data.jobs);
    const modes = div("mode-switch");
    function display() {
      const query = search.value.trim().toLowerCase();
      roster.dataset.mode = mode;
      for (const b of modes.children) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
      const matches = workers.flatMap((w, i) => [w.id, w.name, w.instructions, ctx.runtimeName(w)]
        .some(s => s.toLowerCase().includes(query)) ? [card(ctx, w, i, activity.get(w.id))] : []);
      roster.replaceChildren(...matches.length ? matches : [div("missing-members", tr("没有匹配的成员", "No matching Workers"))]);
    }
    for (const [value, name] of [["grid", tr("卡片视图", "Card view")], ["list", tr("列表视图", "List view")]]) {
      const b = button("", () => { mode = value; display(); }, icon(value));
      b.dataset.mode = value;
      b.setAttribute("aria-label", name);
      b.title = name;
      modes.append(b);
    }
    search.oninput = display;
    display();
    const add = button("primary", () => editMember(ctx), icon("add"), tr("新增 Worker", "Add Worker"));
    const presets = templates.filter(t => !workers.some(w => w.id === t.id));
    const kits = presets.length && div("kits",
      div("bar", icon("stellar"), el("h2", "", tr("从模板创建", "Start from a template")), hint(tr("可自定义职责与形象", "Customize the role and avatar"))),
      div("kit-grid", presets.map(t => button("kit", () => editMember(ctx, null, t),
        portrait(t), div("grow", el("strong", "", t.name), hint(tr("使用模板", "Use template"))), icon("add")))));
    const notice = ctx.settingsNotice();
    const restore = lastSearch && lastSearch === document.activeElement;
    root.replaceChildren(div("crew-toolbar", link("workers", icon("chat"), "Pasa Club"), el("h1", "", tr("团队管理", "Manage team")), el("span", "count", workers.length), div("grow"),
      div("member-search", icon("search"), search), modes, add), ...[notice, roster, kits,
      div("crew-links", link("prompts", icon("file"), tr("集中编辑启动 Prompt", "Edit startup prompts")), link("tasks", icon("tasks"), tr("全部任务", "All tasks")))].filter(Boolean));
    if (restore) {
      search.focus({ preventScroll: true });
      search.setSelectionRange(lastSearch.selectionStart, lastSearch.selectionEnd);
    }
    root._crewKey = key;
  }
  if (workerId) {
    const w = workers.find(m => m.id === workerId);
    if (w) editMember(ctx, w);
    else ctx.toast(tr("这位成员已不在当前配置中。", "This Worker is no longer in the current configuration."));
  }
}
