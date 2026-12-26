import { t as tr, errorText } from "./i18n.js";
// All paths belong to the Pasa host, which may use a different OS than the browser.
export function defaultDirectory(workspaces, workerId) {
  if (!workspaces) return "";
  if (workerId === undefined) return workspaces.template;
  return workerId ? workspaces.workers + workspaces.separator + workerId : workspaces.workers;
}

export function directoryField(ctx, draft, onEdit = () => {}) {
  const { el, div, icon, button, hint, current: { workspaces } } = ctx;
  const input = el("input");
  input.name = "cwd";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = draft.cwd;
  input.setAttribute("aria-label", tr("工作目录", "Working directory"));
  const reset = button("link cwd-reset", () => set(""), tr("恢复默认", "Reset to default"));
  const browse = button("secondary cwd-browse", () => {
    const initial = input.value || input.placeholder;
    // An automatic Worker directory may not exist before its first task.
    openPicker(ctx, initial, !input.value && draft.id ? workspaces.pa : undefined, set);
  }, icon("folder"), tr("选择", "Browse"));
  browse.setAttribute("aria-label", tr("选择工作目录", "Select working directory"));
  browse.setAttribute("aria-haspopup", "dialog");
  const note = hint("");
  const node = div("field cwd-field", div("bar", el("span", "grow", tr("工作目录", "Working directory")), reset),
    div("bar", input, browse), note);
  node.update = (disabled = false) => {
    input.disabled = disabled;
    if (disabled) draft.cwd = input.value = "";
    browse.hidden = disabled || !workspaces;
    reset.hidden = disabled || !input.value;
    input.placeholder = disabled ? tr("当前模板不使用工作目录", "This profile has no working directory") : defaultDirectory(workspaces, draft.id);
    input.title = input.value || input.placeholder;
    note.hidden = disabled;
    note.textContent = !input.value ? tr("默认 · ", "Default · ") + input.placeholder :
      draft.id == null ? tr("影子与主 Agent 共用这个目录。", "Shadow shares this folder with PA.") : tr("自定义目录，切换运行时后保留。", "Custom folder. Switching runtimes keeps it.");
  };
  function set(value) {
    draft.cwd = input.value = value;
    node.update();
    onEdit();
  }
  input.oninput = () => set(input.value);
  node.update();
  return node;
}

export function openPicker({ el, div, icon, button, hint, current }, initial, fallback, choose) {
  const dialog = el("dialog", "studio-dialog directory-dialog");
  dialog.setAttribute("aria-label", tr("选择工作目录", "Select working directory"));
  const close = () => dialog.close();
  const dismiss = button("icon-button", close, icon("close"));
  dismiss.setAttribute("aria-label", tr("关闭", "Close"));
  const path = el("input", "grow");
  path.name = "path";
  path.setAttribute("aria-label", tr("目录路径", "Directory path"));
  path.spellcheck = false;
  path.autocomplete = "off";
  const up = button("secondary directory-up", () => load(folder.parent), icon("arrow"));
  up.title = tr("上一级", "Up one level");
  up.setAttribute("aria-label", up.title);
  const address = el("form", "bar directory-address", up, path, el("button", "secondary", tr("前往", "Go")));
  address.onsubmit = event => { event.preventDefault(); load(path.value); };
  const filter = el("input", "grow");
  filter.type = "search";
  filter.name = "filter";
  filter.placeholder = tr("筛选当前目录", "Filter this folder");
  filter.setAttribute("aria-label", filter.placeholder);
  const hidden = el("input");
  hidden.type = "checkbox";
  const list = div("directory-list");
  const status = el("div", "directory-status");
  status.setAttribute("role", "status");
  let folder, request, creating = false;
  const use = button("primary directory-use", () => { choose(folder.path); close(); }, tr("使用此目录", "Use this folder"));
  const add = button("link directory-new", () => edit(true), icon("add"), tr("新建文件夹", "New folder"));
  const actions = div("bar directory-actions", add, div("grow"), button("secondary", close, tr("取消", "Cancel")), use);
  const name = el("input", "grow");
  name.name = "name";
  name.autocomplete = "off";
  name.placeholder = tr("新文件夹名称", "New folder name");
  name.setAttribute("aria-label", name.placeholder);
  const submit = el("button", "primary", tr("创建并进入", "Create & open"));
  const cancel = button("secondary", () => edit(false), tr("取消", "Cancel"));
  const create = el("form", "bar directory-create", name, cancel, submit);
  create.hidden = true;
  function edit(enabled) {
    actions.hidden = enabled;
    create.hidden = !enabled;
    for (const row of [address, shortcuts, filters, list]) row.inert = enabled;
    status.textContent = "";
    name.value = "";
    submit.disabled = true;
    if (enabled) name.focus();
    else add.focus();
  }
  name.oninput = () => {
    status.textContent = "";
    submit.disabled = !name.value.trim();
  };
  create.onsubmit = async event => {
    event.preventDefault();
    if (creating || create.hidden || !folder || !name.value.trim()) return;
    creating = name.disabled = cancel.disabled = submit.disabled = true;
    try {
      const result = await fetch("/api/directories", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: folder.path, name: name.value.trim() }),
      });
      const data = await result.json();
      if (!dialog.open) return;
      if (!result.ok || !data.path) {
        status.textContent = errorText(data.error) || tr("无法创建文件夹，请检查名称和目录权限。", "Could not create this folder. Check its name and permissions.");
        return;
      }
      edit(false);
      await load(data.path);
    } catch {
      status.textContent = tr("未收到创建回执，请先检查目录。", "No confirmation received. Check the folder before retrying.");
    } finally {
      creating = name.disabled = cancel.disabled = submit.disabled = false;
      if (dialog.open && !create.hidden) name.focus();
    }
  };
  path.oninput = () => { add.disabled = use.disabled = !folder || path.value !== folder.path; };
  function render() {
    if (!folder) return;
    const query = filter.value.trim().toLowerCase();
    const entries = folder.entries.filter(entry => (hidden.checked || !entry.name.startsWith("."))
      && entry.name.toLowerCase().includes(query));
    list.replaceChildren(...entries.map(entry => button("directory-entry", () => load(entry.path),
      icon("folder"), el("span", "grow", entry.name), icon("forward"))));
    if (!entries.length) list.append(hint(query ? tr("没有匹配的子目录", "No matching folders") : tr("没有可见的子目录", "No visible subfolders")));
    list.scrollTop = 0;
  }
  filter.oninput = hidden.onchange = render;
  async function load(target, retry) {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    const navigating = list.contains(document.activeElement);
    folder = undefined;
    up.disabled = add.disabled = use.disabled = true;
    path.value = target;
    filter.value = "";
    list.replaceChildren();
    status.textContent = tr("正在读取目录…", "Loading folders…");
    try {
      const response = await fetch("/api/directories?" + new URLSearchParams({ path: target }), { signal, cache: "no-store" });
      const data = await response.json();
      if (signal.aborted) return;
      if (!response.ok) {
        if (retry && retry !== target && path.value === target) return load(retry);
        status.textContent = errorText(data.error) || tr("无法打开这个目录。", "Could not open this folder.");
        return;
      }
      folder = data;
      if (path.value === target) path.value = data.path;
      path.scrollLeft = path.scrollWidth;
      up.disabled = !data.parent;
      add.disabled = use.disabled = path.value !== data.path;
      status.textContent = "";
      render();
      if (navigating && !dialog.contains(document.activeElement)) (list.querySelector("button") || use).focus();
    } catch {
      if (!signal.aborted) status.textContent = tr("读取目录失败，请检查 Pasa 服务后重试。", "Could not list folders. Check the Pasa service and try again.");
    }
  }
  const shortcuts = div("bar directory-shortcuts",
      button("", () => load(folder?.home || "~"), icon("home"), tr("主目录", "Home")),
      button("", () => load(current.workspaces.pa), icon("bot"), tr("PA 目录", "PA folder")),
      button("", () => load(folder?.launch || "."), icon("local"), tr("启动目录", "Launch folder")));
  const filters = div("bar directory-filter", filter, el("label", "", hidden, tr("显示隐藏目录", "Show hidden folders")));
  dialog.append(
    div("bar", el("h2", "grow", tr("选择工作目录", "Select working directory")), hint(tr("Pasa 所在主机", "Pasa host")), dismiss),
    address, shortcuts, filters, list, status, actions, create,
  );
  dialog.oncancel = event => {
    if (create.hidden) return;
    event.preventDefault();
    if (!creating) edit(false);
  };
  dialog.onkeydown = event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    const row = event.target.closest(".directory-entry");
    if (!row && event.target !== filter) return;
    event.preventDefault();
    const previous = event.key === "ArrowUp";
    (row ? (previous ? row.previousElementSibling || filter : row.nextElementSibling) : list.firstElementChild)?.focus();
  };
  dialog.onclose = () => { request?.abort(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  load(initial, fallback);
}
