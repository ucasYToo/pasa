import { t as tr, locale, errorText } from "./i18n.js";
// Keep drafts in this tab only. Background status updates must not replace a live editor.
const drafts = new Map();
const selected = new Map();
const collapsed = new Set();
const key = (scope, path) => scope + "/" + path;
const date = value => new Date(value).toLocaleString(locale, { hour12: false });
const heading = { memory: tr("记忆文件", "Memory files"), notes: tr("Shadow 笔记", "Shadow notes"), maintenance: tr("版本与维护", "Version history") };
let workspace;

// A PA change to the other field may still be in transit when the owner saves.
export function dailyMemoryPatch(draft, saved) {
  const patch = {};
  if (draft.time !== saved.time) patch.time = draft.time;
  if (draft.prompt !== saved.prompt) patch.prompt = draft.prompt;
  return Object.keys(patch).length ? patch : undefined;
}

// Only refresh this status line on live updates. The editor keeps its focus and draft.
export function memoryReviewPanel({ div, el, button, icon, link, badge, postSettings, refresh }) {
  const feedback = div("mf-review-status");
  feedback.setAttribute("role", "status");
  const action = button("secondary", start, icon("refresh"), tr("立即整理", "Review now"));
  const panel = div("sheet mf-review",
    div("row", el("strong", "grow", tr("手动整理", "Manual review")), action),
    el("p", "", tr("按已保存的偏好整理 PA、影子和已开启整理的 Worker。保留当前会话和当天笔记，定时整理照常执行。",
      "Review PA, Shadow and enabled Workers using saved instructions. Keep sessions and today’s notes intact. The scheduled review still runs.")),
    feedback);
  const labels = {
    running: [tr("正在整理", "Reviewing"), "busy"],
    completed: [tr("整理完成", "Review complete"), "good"],
    partial: [tr("部分失败", "Partially failed"), "warn"],
    failed: [tr("整理失败", "Review failed"), "bad"],
  };
  let result, requesting = false, dirty, simulated, error, lastSnapshot, rendered;
  function render() {
    const key = JSON.stringify([result, requesting, dirty, simulated, error]);
    if (key === rendered) return;
    rendered = key;
    action.disabled = requesting || result?.status === "running" || dirty || simulated;
    feedback.replaceChildren();
    if (requesting) feedback.append(badge(tr("正在启动…", "Starting…"), "busy"));
    else if (error) feedback.append(badge(error, "bad"));
    else if (result) {
      const { status, reviewed, failed, traceId } = result;
      feedback.append(badge(...labels[status]),
        tr("Worker 成功 " + reviewed + " · 失败 " + failed, "Workers reviewed {0} · Failed {1}", reviewed, failed));
      if (status === "failed" || status === "partial") {
        const id = encodeURIComponent(traceId);
        feedback.append(link("pa/trace/" + id, tr("查看 PA 轨迹", "View PA trace")),
          link("shadow-agent/trace/" + id, tr("查看影子轨迹", "View Shadow trace")));
      }
    }
    if (dirty) feedback.append(tr("请先保存或放弃改动，再立即整理。", "Save or discard your changes before starting a review."));
  }
  async function start() {
    if (action.disabled) return;
    requesting = true;
    error = null;
    render();
    try {
      const response = await postSettings("/api/memory/review", {});
      // A fast run may finish over the live stream before the POST returns.
      if (response.traceId !== result?.traceId || result.status === "running") result = response;
    } catch (e) {
      error = e instanceof TypeError ? tr("无法确认整理状态，请检查本机连接。", "Check the connection to verify the review status.") : e.message;
    } finally {
      requesting = false;
      render();
      refresh();
    }
  }
  panel.update = (snapshot, hasEdits, isSimulated) => {
    dirty = hasEdits;
    simulated = isSimulated;
    const key = JSON.stringify(snapshot);
    if (lastSnapshot !== key) {
      lastSnapshot = key;
      result = snapshot;
      error = null;
    }
    render();
  };
  return panel;
}

export function dailyMemoryEditor(ctx) {
  const { edits, current, el, div, link, icon, heading, hint, settingsNote, updateFooter } = ctx;
  const model = edits.dailyMemory;
  const active = current.active.dailyMemory.time;
  const time = el("input");
  time.type = "time";
  time.required = true;
  const prompt = el("textarea");
  prompt.maxLength = 4000;
  prompt.rows = 4;
  prompt.placeholder = tr("例如，优先记住已确认的决定和待办。保留任务编号，省略临时讨论。",
    "For example, keep confirmed decisions, open tasks and task IDs. Skip tentative ideas.");
  for (const [key, input] of [["time", time], ["prompt", prompt]]) {
    input.name = key;
    input.value = model[key];
    input.oninput = () => {
      model[key] = input.value;
      updateFooter();
    };
  }
  return [
    heading(ctx.simulated
      ? tr("已设为本机时间 " + active + "。模拟运行时不执行记忆整理。",
        "Set to {0} (host time). Simulated runtimes skip memory reviews.", active)
      : tr("当前每天 " + active + " 整理记忆，按 Pasa 所在设备的本地时间计算。",
        "Currently scheduled for {0} daily, in the Pasa host’s local time.", active),
      link("memory", tr("打开记忆文件", "Open memory files"), icon("arrow"))),
    ctx.reviewPanel,
    div("sheet",
      el("label", "field", el("span", "", tr("每天整理时间", "Daily review time")), time,
        hint(tr("保存后立即生效。当天已完成的定时整理不会重复执行，离线错过的时点不补跑。",
          "Changes apply on save. Scheduled reviews run once per day. Missed reviews are skipped while offline."))),
      el("label", "field", el("span", "", tr("整理偏好", "Review instructions")), prompt,
        hint(tr("最多 4000 个字符，留空使用默认规则。请勿填写密钥。", "Up to 4,000 characters. Leave blank for the default rules. Keep secrets out.")))),
    settingsNote(
      el("strong", "", tr("默认整理规则", "Default review rules")),
      tr("PA 结合当天对话和影子笔记，提炼事实与待办。影子核对后更新核心记忆和专题。仅定时整理成功后，PA 和影子交班并开启新会话。",
        "PA drafts facts and tasks from the day’s conversation and Shadow notes. Shadow checks the draft and updates core memory and topic notes. Only a successful scheduled review starts new PA and Shadow sessions."),
      tr("影子为每个开启整理的 Worker 单独整理，只使用该成员当天成功任务的最终回复。默认开启，可在成员设置中关闭。公开查询不参与。",
        "Shadow reviews each enabled Worker separately using only that Worker’s final replies from successful tasks that day. Reviews are on by default in Worker settings. Public searches are excluded.")),
  ];
}

window.addEventListener("beforeunload", event => {
  if ([...drafts.values()].some(d => d.dirty)) {
    event.preventDefault();
    event.returnValue = true;
  }
});

export function fileWorkspace(root, ctx) {
  workspace ??= createWorkspace(root, ctx);
  workspace(ctx);
}

function createWorkspace(root, initial) {
  const { div, el, button, hint, icon, badge, link, toast, navigate } = initial;
  const muted = text => el("span", "mf-muted", text);
  const tools = (...items) => div("mf-tools", ...items);
  const spacer = () => div("grow");
  let ctx, route, scope = "pa", state, request = 0, saving = false, revision, viewingDiff = false;
  let preview = false, roster = "", lastLoad = 0;
  const activeFiles = () => state.files.filter(f => f.scope === scope);
  const worker = id => ctx.current?.active?.workers.find(w => "worker:" + w.id === id);
  const name = id => id === "pa" ? tr("主会话 PA", "Primary agent") : id === "shadow" ? "Shadow" : worker(id)?.name || id.slice(7);
  const editing = () => route !== "maintenance";
  const draft = path => drafts.get(key(scope, path));

  root.classList.add("mf-page");

  async function load(manual = false) {
    if (saving) return;
    const token = ++request;
    lastLoad = Date.now();
    try {
      const res = await fetch("/api/memory");
      if (!res.ok) throw new Error();
      const next = await res.json();
      if (token !== request) return;
      const stamp = value => JSON.stringify(value?.files.map(f => [f.scope, f.path, f.revision, f.updatedAt]));
      const changed = !state || stamp(state) !== stamp(next) || String(state.scopes) !== String(next.scopes)
        || state.directories?.[scope] !== next.directories?.[scope];
      state = next;
      if (changed) render();
      if (manual) toast(tr("已读取本地版本，编辑中的草稿已保留。", "Loaded the local version. Your draft is intact."));
    } catch {
      if (token !== request) return;
      if (state) { if (manual) toast(tr("读取失败，请检查本地服务。", "Could not load data. Check the local service.")); return; }
      root.replaceChildren(div("mf-empty", icon("memory"), el("h2", "", tr("无法读取记忆文件", "Could not read memory files")),
        button("secondary", () => load(), tr("重新读取", "Reload"))));
    }
  }

  async function write(input, oldPath) {
    if (saving) return;
    saving = true;
    ++request;
    render();
    try {
      const res = await fetch("/api/memory", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      });
      const result = await res.json();
      if (!res.ok) { toast(errorText(result.error) || tr("保存失败，草稿已保留。", "Save failed. Your draft is intact.")); return; }
      state = result;
      drafts.delete(key(input.scope, oldPath));
      if (selected.get(input.scope) === oldPath) selected.set(input.scope, input.path);
      const parts = input.path.split("/");
      for (let i = 1; i < parts.length; i++) collapsed.delete(key(input.scope, parts.slice(0, i).join("/") + "/"));
      if (scope === input.scope) { preview = false; revision = undefined; viewingDiff = false; }
      toast(input.restoreRevision ? tr("已恢复为新版本，先前的内容仍可查看。", "Restored as a new version. Previous versions remain available.") : tr("已保存到本地记忆库。", "Saved to local memory."));
    } catch {
      toast(tr("没有收到保存结果，请刷新核对。草稿已保留。", "No confirmation received. Refresh to verify. Your draft is intact."));
    } finally {
      saving = false;
      render();
    }
  }

  function choose(path) {
    selected.set(scope, path);
    preview = false;
    revision = undefined;
    viewingDiff = false;
    render();
  }
  function create() {
    if (!draft("")) drafts.set(key(scope, ""), { scope, path: "", content: "", baseRevision: 0 });
    choose("");
    root.querySelector(".mf-name")?.focus();
  }

  function tree(files, current) {
    const nodes = { folders: new Map(), files: [] };
    for (const file of files) {
      const names = file.path.split("/");
      let branch = nodes;
      for (const part of names.slice(0, -1)) {
        if (!branch.folders.has(part)) branch.folders.set(part, { folders: new Map(), files: [] });
        branch = branch.folders.get(part);
      }
      branch.files.push(file);
    }
    const leaf = (path, title) => {
      const b = button("mf-leaf", () => choose(path), icon("file"), el("span", "", title));
      b.title = path || tr("未保存的新文件", "Unsaved new file");
      b.dataset.path = path;
      b.setAttribute("aria-pressed", String(path === current));
      b.classList.toggle("mf-dirty", !!draft(path)?.dirty);
      return b;
    };
    const branch = (node, prefix) => {
      const body = div("mf-branch");
      for (const [folder, children] of node.folders) {
        const id = prefix + folder + "/";
        const details = el("details", "", el("summary", "", icon("down"), folder), branch(children, id));
        details.open = !collapsed.has(id);
        details.ontoggle = () => details.open ? collapsed.delete(id) : collapsed.add(id);
        body.append(details);
      }
      for (const f of node.files) body.append(leaf(f.path, f.path.split("/").at(-1)));
      return body;
    };
    const filesView = branch(nodes, scope + "/");
    if (draft("") && editing()) filesView.prepend(leaf("", tr("新文件 · 草稿", "New file · Draft")));
    if (!filesView.childElementCount) filesView.append(div("mf-no-files", tr("暂无文件", "No files yet")));
    const size = files.reduce((n, file) => /^(notes|raw)\//i.test(file.path) ? n : n + file.content.length, 0);
    const add = editing() && button("link", create, icon("add"), tr("新建", "New"));
    const meter = el("progress");
    meter.max = 12000;
    meter.value = size;
    meter.setAttribute("aria-label", tr("常驻记忆用量", "Always-loaded memory usage"));
    return div("mf-col mf-files", div("mf-cap", tr("文件目录", "Files"), spacer(), add),
      div("mf-tree", filesView), div("mf-size", meter, muted(tr(`常驻记忆 · ${size} / 12000 字符`, "Always loaded · {0} / 12000 characters", size))));
  }

  function editor(file) {
    const path = file?.path ?? "";
    const d = draft(path) || { scope, path, content: file.content, baseRevision: file.revision };
    const stale = file && d.baseRevision !== file.revision;
    const input = el("input", "mf-name");
    input.placeholder = tr("相对 memory/ 的文件名，如 core.md", "File name under memory/, e.g. core.md");
    input.setAttribute("aria-label", tr("文件名", "File name"));
    input.maxLength = 120;
    input.value = d.path;
    input.readOnly = saving;
    const area = el("textarea", "mf-text");
    area.placeholder = scope === "shadow" ? tr("记录核实线索，例如「上次发布报告见 j12」。", "Add a source to check, such as “See j12 for the last release report.”")
      : scope === "pa" ? tr("写下希望 Pasa 记住的事实、习惯或约定…", "Add facts, preferences or agreements for Pasa to remember…")
      : tr("记录希望这位成员长期记住的背景、习惯或约定…", "Add context, preferences or agreements for this Worker to remember…");
    area.setAttribute("aria-label", tr("记忆文件内容", "Memory file content"));
    area.value = d.content;
    area.readOnly = saving;
    area.spellcheck = false;
    const save = () => {
      if (!d.dirty || saving || stale) return;
      const raw = d.path.trim().normalize("NFC");
      if (!raw) { toast(tr("请填写文件名。", "Enter a file name.")); input.focus(); return; }
      const target = path || (/\.md$/i.test(raw) ? raw : raw + ".md");
      if (!file && activeFiles().some(f => f.path === target)) {
        toast(tr("同名文件已存在。请换个文件名，或打开原文件编辑。", "A file with this name already exists. Choose a different name or open the original."));
        return;
      }
      if (d.content.length > state.maxLength) { toast(tr("正文超出单个文件的长度限制。", "This file exceeds the character limit.")); return; }
      write({ scope, path: target, content: d.content, baseRevision: d.baseRevision }, path);
    };
    const cancel = button("link", () => {
      if (d.dirty && !confirm(tr("放弃对这个文件的未保存修改？", "Discard unsaved changes to this file?"))) return;
      drafts.delete(key(scope, path));
      if (!path) selected.delete(scope);
      preview = false;
      render();
    }, file ? tr("放弃修改", "Discard changes") : tr("取消", "Cancel"));
    const submit = button("primary", save, saving ? tr("保存中…", "Saving…") : tr("保存", "Save"));
    submit.title = tr("保存 · ⌘ / Ctrl + S", "Save · ⌘ / Ctrl + S");
    const count = muted("");
    const status = muted("");
    const sync = () => {
      d.path = input.value;
      d.content = area.value;
      d.dirty = file ? d.content !== file.content : !!(d.path || d.content);
      if (d.dirty || !file) drafts.set(key(scope, path), d);
      else drafts.delete(key(scope, path));
      count.textContent = tr(`${d.content.length} / ${state.maxLength} 字符`, "{0} / {1} characters", d.content.length, state.maxLength);
      count.classList.toggle("danger", d.content.length > state.maxLength);
      status.textContent = d.dirty ? tr("未保存", "Unsaved") : file ? tr("上次保存 ", "Last saved ") + date(file.updatedAt) : tr("未创建", "Not created");
      status.classList.toggle("mf-pending", d.dirty);
      cancel.hidden = !!file && !d.dirty;
      cancel.disabled = saving;
      submit.disabled = saving || !d.dirty || stale || d.content.length > state.maxLength;
      root.querySelector(".mf-leaf[aria-pressed=true]")?.classList.toggle("mf-dirty", d.dirty);

    };
    sync();
    area.oninput = input.oninput = sync;
    input.onkeydown = e => { if (e.key === "Enter") area.focus(); };
    const editTab = button("", () => { preview = false; render(); root.querySelector("textarea")?.focus(); }, tr("编辑", "Edit"));
    const viewTab = button("", () => { preview = true; render(); }, tr("预览", "Preview"));
    editTab.setAttribute("aria-pressed", String(!preview));
    viewTab.setAttribute("aria-pressed", String(preview));
    const head = div("mf-cap", icon("file"), file ? el("strong", "mf-path", path) : input,
      file && badge("v" + file.revision), spacer(), cancel, submit);
    const tabs = tools(div("switch", editTab, viewTab), spacer(),
      file ? link(ctx.path("versions"), icon("clock"), tr("版本历史", "Version history")) : muted(tr("Markdown · 支持 / 分层", "Markdown · Use / for folders")));
    const alert = stale && div("mf-conflict", tr("本地已有更新。你的草稿仍保留，可查看版本历史后另行合并。", "A newer version is available. Your draft is intact. Check the history to merge your edits."),
      button("link", () => {
        if (!confirm(tr("在最新版本基础上继续编辑当前草稿？保存后会生成新版本。", "Continue editing your draft on top of the latest version? Saving will create a new version."))) return;
        d.baseRevision = file.revision;
        render();
      }, tr("继续编辑草稿", "Continue editing")));
    const article = div("mf-editor", head, tabs, alert,
      preview ? markdown(d.content, el) : area,
      div("mf-foot", status, spacer(), count));
    article.onkeydown = event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        save();
      }
    };
    return article;
  }

  function history(file) {
    const versions = [file, ...file.history];
    const index = Math.max(0, versions.findIndex(v => v.revision === revision));
    const version = versions[index], previous = versions[index + 1];
    const select = el("select", "mf-revisions");
    select.setAttribute("aria-label", tr("查看版本", "View history"));
    for (const v of versions) {
      select.add(new Option(`v${v.revision} · ${date(v.updatedAt)}` + (v === file ? tr(" · 当前", " · Current") : ""), v.revision));
    }
    select.value = version.revision;
    select.onchange = () => { revision = Number(select.value); render(); };
    const dirty = draft(file.path)?.dirty;
    const restore = button("primary", () => {
      if (!confirm(tr(`将「${file.path}」的 v${version.revision} 恢复为新版本？先前的版本会保留。`, "Restore v{0} of “{1}” as a new version? Prior versions are kept.", version.revision, file.path))) return;
      write({ scope, path: file.path, restoreRevision: version.revision, baseRevision: file.revision }, file.path);
    }, tr("恢复此版", "Restore version"));
    restore.disabled = index === 0 || !!dirty || saving;
    const back = link(ctx.path("memory"), tr("返回编辑", "Back to editor"), icon("arrow"));
    const mode = button("secondary", () => { viewingDiff = !viewingDiff; render(); },
      viewingDiff ? tr("查看正文", "View content") : tr("查看变更", "View changes"));
    const info = version.restoredFrom ? tr("由 v", "Restored from v") + version.restoredFrom + tr(" 恢复", "") : index === versions.length - 1 ? tr("首次保存", "First save") : tr("手动编辑", "Manual edit");
    return div("mf-editor",
      div("mf-cap", icon("file"), el("strong", "mf-path", file.path), spacer(), back),
      tools(select, mode, spacer(), restore),
      dirty && div("mf-conflict", tr("当前文件有未保存的草稿。请先返回编辑并保存或放弃修改，再恢复历史版本。", "This file has unsaved changes. Save or discard them before restoring a version.")),
      viewingDiff ? difference(previous, version, el) : markdown(version.content, el),
      div("mf-foot", muted(info), spacer(), muted(tr(`共 ${versions.length} 版 · ${version.content.length} 字符`, "{0} versions · {1} characters", versions.length, version.content.length))));
  }

  function roleFolder(directory) {
    const path = el("code", "", directory);
    const copy = button("link", async () => {
      try {
        await navigator.clipboard.writeText(directory);
        toast(tr("已复制目录路径", "Folder path copied"));
      } catch {
        window.getSelection()?.selectAllChildren(path);
        toast(tr("请手动复制目录路径。", "Copy the folder path manually."));
      }
    }, tr("复制路径", "Copy path"));
    const guide = worker(scope)?.webSearch
      ? tr("联网查询使用独立临时会话，不加载本地角色文件或记忆。", "Public search runs in a temporary session without local role files or memory.")
      : scope.startsWith("worker:")
      ? tr("在 CLAUDE.md 或 AGENTS.md 查看执行约定，在 SOUL.md 的 user 标记下补充偏好。memory/core.md 会随成员切换项目。",
        "See CLAUDE.md or AGENTS.md for execution rules. Add preferences below the user marker in SOUL.md. This Worker keeps memory/core.md across projects.")
      : tr("在 SOUL.md 的 user 标记下编辑个人约定。启动时加载 memory/core.md，按需检索 memory/notes/，读取 memory/raw/ 需指定文件路径。",
        "Edit preferences below the user marker in SOUL.md. Pasa loads memory/core.md at startup and searches memory/notes/ on demand. For memory/raw/, specify the exact file path.");
    return div("mf-folder", div("mf-folder-path", icon("folder"),
      el("strong", "", tr("角色目录", "Agent folder")), path, copy), muted(guide));
  }

  function render() {
    if (!state) return;
    if (!state.scopes.includes(scope)) {
      root.replaceChildren(div("mf-empty", muted(tr("当前成员没有可用的记忆空间。", "No memory storage is available for this member."))));
      return;
    }
    const files = activeFiles();
    const path = selected.get(scope);
    const creating = editing() && path === "" && draft("");
    const file = !creating && (files.find(f => f.path === path) || files[0]);
    if (file) selected.set(scope, file.path);
    const note = !editing() ? tr("选择文件查看各次保存的内容。恢复会新增一版。", "Choose a file to view its history. Restoring creates a new version.")
      : scope === "shadow" ? tr("daily/HANDOFF.md 和 daily/TODAY.md 在主 Agent 启动时共享。其余笔记供影子核实。", "PA reads daily/HANDOFF.md and daily/TODAY.md at startup. Other notes are for Shadow’s own checks.")
      : scope === "pa" ? tr("常驻记忆从 PA 下一轮回复起生效。", "Always-loaded memory applies from the next PA turn.")
      : worker(scope)?.webSearch ? tr("联网查询不加载本地记忆。", "Public search skips local memory.")
      : tr("常驻记忆从这位 Worker 下一次执行起生效。", "Always-loaded memory applies on this Worker’s next run.");
    const header = div("mf-heading", el("h1", "", heading[route]), muted(note), spacer(),
      button("secondary", () => load(true), icon("refresh"), tr("刷新", "Refresh")));
    const body = file || creating
      ? editing() ? editor(file) : history(file)
      : div("mf-empty", div("mf-paper", icon(editing() ? "file" : "clock")),
        el("h2", "", name(scope) + (editing() ? tr(" 暂无已保存的记录", " has no saved entries yet") : tr(" 暂无历史版本", " has no earlier versions"))),
        muted(editing() ? tr("可按主题建立 Markdown 文件，保存后再使用。", "Create a Markdown file for each topic and save it to start using it.") : tr("保存第一份文件后即可在这里查看历史。", "History will appear here after your first save.")),
        editing() ? button("primary", create, icon("add"), tr("新建文件", "New file")) : link(ctx.path("memory"), tr("前往编辑", "Open editor"), icon("arrow")));
    const directory = state.directories?.[scope];
    const storage = directory ? tr("本地 Markdown", "Local Markdown")
      : ctx.current?.profile === "临时配置" ? tr("临时数据库，退出后清空", "Temporary database, cleared on exit") : tr("本地记忆库", "Local memory");
    const caption = div("mf-caption", icon("info"),
      muted(tr(`${storage} · 编辑器保存的最新非空正文可能发送给所选模型。清空并保存可停用，历史仍保留。`, "{0} · The latest nonempty content saved here may be sent to the selected model. Clear and save to disable it while keeping history.", storage)));
    const focused = document.activeElement;
    const activeField = root.contains(focused) && focused.matches(".mf-text,.mf-name") ? focused : null;
    root.replaceChildren(header, ...(directory ? [roleFolder(directory)] : []),
      div("mf-board", tree(files, creating ? "" : file?.path), body), caption);
    for (const selector of [".mf-tree"]) {
      const panel = root.querySelector(selector);
      const item = panel.querySelector('[aria-pressed="true"]');
      if (!item) continue;
      const bounds = panel.getBoundingClientRect();
      const target = item.getBoundingClientRect();
      if (target.right > bounds.right) panel.scrollLeft += target.right - bounds.right + 8;
      if (target.bottom > bounds.bottom) panel.scrollTop += target.bottom - bounds.bottom + 8;
    }
    if (activeField) {
      const next = root.querySelector("." + activeField.className);
      if (next && next.value === activeField.value) {
        next.focus({ preventScroll: true });
        next.setSelectionRange(activeField.selectionStart, activeField.selectionEnd);
        next.scrollTop = activeField.scrollTop;
      }
    }
  }

  return next => {
    ctx = next;
    const changed = route !== next.route || scope !== ctx.scope;
    if (changed) {
      route = next.route;
      scope = ctx.scope;
      preview = false;
      viewingDiff = false;
      revision = undefined;
    }
    const signature = JSON.stringify([ctx.data.runtime, ctx.current?.active?.workers.map(w => [w.id, w.name, w.runtime])]);
    if (changed || roster !== signature) {
      roster = signature;
      if (state) render();
      else root.replaceChildren(div("mf-empty", hint(tr("正在读取本地记忆…", "Loading local memory…"))));
    }
    if (changed || Date.now() - lastLoad > 2000) load();
  };
}

// A text-only Markdown subset. Never create raw HTML, embedded images or remote links.
function markdown(text, el) {
  const article = el("article", "mf-preview");
  if (!text.trim()) article.append(el("p", "mf-muted", tr("暂无正文", "No content yet")));
  let list, code;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) {
      if (code) code = null;
      else { code = el("pre"); article.append(code); }
      list = null;
      continue;
    }
    if (code) { code.append(line + "\n"); continue; }
    const bullet = /^\s*(?:[-*+] |(\d+)\. )(.*)/.exec(line);
    const title = /^(#{1,4}) (.*)/.exec(line);
    const quote = /^> (.*)/.exec(line);
    let parent = article;
    if (bullet) {
      const tag = bullet[1] ? "ol" : "ul";
      if (list?.localName !== tag) { list = el(tag); article.append(list); }
      parent = list;
    } else list = null;
    if (!line.trim()) continue;
    const node = el(bullet ? "li" : title ? "h" + title[1].length : quote ? "blockquote" : "p");
    const body = bullet?.[2] ?? title?.[2] ?? quote?.[1] ?? line;
    for (const part of body.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)) {
      if (part.startsWith("**") && part.endsWith("**")) node.append(el("strong", "", part.slice(2, -2)));
      else if (part.startsWith("`") && part.endsWith("`")) node.append(el("code", "", part.slice(1, -1)));
      else node.append(part);
    }
    parent.append(node);
  }
  return article;
}

// Display the changed range, omitting the unchanged prefix and suffix.
function difference(previous, version, el) {
  const old = previous?.content ? previous.content.split("\n") : [];
  const next = version.content ? version.content.split("\n") : [];
  let start = 0, a = old.length, b = next.length;
  while (start < a && start < b && old[start] === next[start]) start++;
  while (a > start && b > start && old[a - 1] === next[b - 1]) { a--; b--; }
  const label = previous ? `v${previous.revision} → v${version.revision}` : tr("首次保存", "First save");
  const diff = el("div", "mf-preview mf-diff", el("p", "mf-muted", label + tr(" · 变更区段", " · Changes")));
  if (a === start && b === start) diff.append(tr("正文未变化", "No changes to content"));
  for (const line of old.slice(start, a)) diff.append(el("div", "mf-removed", "−  " + line));
  for (const line of next.slice(start, b)) diff.append(el("div", "mf-added", "+  " + line));
  return diff;
}
