import { t as tr } from "./i18n.js";
// The runtime plugin owns the catalogue. Share in-flight discovery across role
// editors, but let reopening settings pick up changes to the local runtime.
const pending = new Map();
function discover(runtime) {
  if (!pending.has(runtime)) {
    const query = new URLSearchParams({ runtime });
    pending.set(runtime, fetch("/api/models?" + query, { cache: "no-store" }).then(response => {
      if (!response.ok) throw new Error("Model discovery failed");
      return response.json();
    }).finally(() => pending.delete(runtime)));
  }
  return pending.get(runtime);
}

export function paRuntime(pa, template) {
  return pa.runtime === "inherit" ? template.runtime : pa.runtime;
}

export function modelOptions(catalogue, draft, parent) {
  const fallback = parent?.model || catalogue.defaultModel;
  const selected = catalogue.models.find(m => m.id === (draft.model || fallback));
  return {
    model: fallback,
    effort: (!draft.model && parent?.effort) || selected?.defaultEffort,
    efforts: selected?.efforts ?? catalogue.efforts ?? [],
  };
}

function entry(title, control, name) {
  const field = document.createElement("label");
  field.className = "field";
  control.name = name;
  const heading = document.createElement("span");
  heading.textContent = title;
  field.append(heading, control);
  return field;
}

function defaultOption(source, value) {
  return new Option(value ? source + " · " + value : source, "");
}

// A blank choice removes the override. Do not normalize a saved choice just
// because a runtime is offline or a previously listed model is unavailable.
export function modelFields(role, draft, onEdit = () => {}) {
  const root = document.createElement("div");
  root.className = "model-fields";
  root.dataset.role = role;
  const model = document.createElement("select");
  const custom = document.createElement("input");
  custom.placeholder = tr("填写模型 ID", "Enter a model ID");
  custom.pattern = ".*\\S.*";
  custom.autocomplete = "off";
  custom.spellcheck = false;
  const choice = entry(tr("模型", "Model"), model, role + ".model");
  const id = entry(tr("自定义模型 ID", "Custom model ID"), custom, role + ".custom");
  const effort = document.createElement("select");
  const strength = entry(tr("推理强度", "Reasoning effort"), effort, role + ".effort");
  const notice = document.createElement("div");
  notice.className = "model-notice hint";
  notice.setAttribute("role", "status");
  let runtime, parent, catalogue, request;
  const source = () => parent ? tr("跟随 PA", "Use PA settings") : tr("运行时默认", "Runtime default");

  function updateEffort() {
    const opts = modelOptions(catalogue, draft, parent);
    const label = draft.model ? tr("模型默认", "Model default") : source();
    effort.replaceChildren(defaultOption(label, opts.effort), ...opts.efforts.map(value => new Option(value, value)));
    if (draft.effort && !opts.efforts.includes(draft.effort)) {
      effort.add(new Option(draft.effort + tr(" · 已保存，当前未列出", " · Saved, currently unlisted"), draft.effort));
    }
    effort.disabled = !draft.effort && !opts.efforts.length;
    if (effort.disabled) effort.replaceChildren(new Option(tr("未提供此选项", "Not available"), ""));
    effort.value = draft.effort || "";
  }

  function show() {
    const { models, custom: allowCustom, efforts } = catalogue;
    if (!models.length && !allowCustom && !efforts?.length && !draft.model && !draft.effort) {
      root.replaceChildren();
      return;
    }
    model.replaceChildren(defaultOption(source(), modelOptions(catalogue, draft, parent).model),
      ...models.map(m => new Option(m.label || m.id, m.id)));
    const missing = draft.model && !models.some(m => m.id === draft.model);
    if (missing && !allowCustom) model.add(new Option(draft.model + tr(" · 已保存，当前未列出", " · Saved, currently unlisted"), draft.model));
    if (allowCustom) {
      const option = new Option(tr("自定义模型…", "Custom model…"), "");
      option.dataset.custom = "true";
      model.add(option);
    }
    model.disabled = model.options.length <= 1;
    model.value = draft.model || "";
    if (missing && allowCustom) model.selectedIndex = model.options.length - 1;
    custom.value = missing && allowCustom ? draft.model : "";
    custom.required = !!custom.value;
    root.replaceChildren(choice, strength);
    if (custom.required) root.append(id);
    updateEffort();
    if (catalogue.fallback) {
      notice.textContent = tr("未读到本机模型列表，暂列插件预置选项。", "Local model list unavailable. Showing the plugin’s built-in options.");
      root.append(notice);
    }
  }
  function choose(value) {
    if (value) draft.model = value;
    else delete draft.model;
    delete draft.effort;
    updateEffort();
    onEdit();
  }
  model.onchange = () => {
    custom.required = !!model.selectedOptions[0]?.dataset.custom;
    custom.value = "";
    if (custom.required) {
      root.append(id);
      custom.focus();
    } else id.remove();
    choose(model.value);
  };
  custom.oninput = () => choose(custom.value.trim());
  effort.onchange = () => {
    if (effort.value) draft.effort = effort.value;
    else delete draft.effort;
    onEdit();
  };
  root.update = async (next, inherited) => {
    if (runtime === next && !draft.model && parent?.model !== inherited?.model) delete draft.effort;
    parent = inherited && { model: inherited.model, effort: inherited.effort };
    if (runtime === next && catalogue) return show();
    if (runtime && runtime !== next) {
      delete draft.model;
      delete draft.effort;
    }
    runtime = next;
    catalogue = undefined;
    notice.textContent = tr("正在读取可用模型…", "Loading available models…");
    root.replaceChildren(notice);
    const ticket = discover(next);
    request = ticket;
    try {
      const result = await ticket;
      if (request !== ticket) return;
      catalogue = result;
      show();
    } catch {
      if (request !== ticket) return;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "link";
      retry.textContent = tr("重试", "Retry");
      retry.onclick = () => root.update(runtime, parent);
      const saved = [draft.model, draft.effort].filter(Boolean).join(" · ");
      notice.replaceChildren(tr("未能读取可用模型", "Could not load models") + (saved ? tr("，保留已选配置 ", ". Keeping selection ") + saved : ""), retry);
    }
  };
  return root;
}
