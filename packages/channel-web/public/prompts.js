import { t as tr } from "./i18n.js";
import { roleAvatar } from "./avatars.js";
import { avatarEditor } from "./crew.js";

// The Worker editor and the role list bind to the same draft. Saving this page must
// never create members, change their runtime or carry over another page's edits.
export function workerPromptPairs(source, target) {
  function byId(workers) {
    const unique = new Map();
    // An ID being edited on the Worker page may be temporarily ambiguous.
    for (const w of workers) unique.set(w.id, unique.has(w.id) ? null : w);
    return unique;
  }
  const saved = byId(target.workers);
  return [...byId(source.workers).values()].flatMap(w => {
    const other = w && saved.get(w.id);
    return other ? [[w, other]] : [];
  });
}

const paExample = tr("你是我的工作搭档，回答时先说结论。\n\n短问题直接回答。需要多人协作时，先说明打算怎么分工，再把任务交给合适的成员。遇到缺少证据的地方，请影子核实。", "You’re my working partner. Lead with the answer.\n\nAnswer simple questions directly. When a task needs several people, explain the plan first and assign it to the right Workers. Ask Shadow to verify uncertain facts.");
const shadowExample = tr("核对每一条依据的来源和日期。遇到矛盾时，分别列出不同说法及适用条件。\n\n用三句话以内给出结论，明确标记仍有疑问的部分。", "Check the source and date of each claim. When sources disagree, explain the different accounts and when each applies.\n\nSummarize in three sentences or fewer and mark remaining uncertainties.");

export function promptEditor({ only, runtime, edits, current, el, div, icon, link, button, hint, updateFooter }) {
  const defaults = current.promptDefaults;
  if (!defaults) return [hint(tr("当前服务不支持启动 Prompt，请重启本地服务。", "This service does not support startup prompts. Restart the local service."))];
  const roles = [
    {
      id: "pa", name: tr("主 Agent", "Primary agent"), label: "PA", symbol: "chat", model: edits, key: "paPrompt",
      saved: current.settings.paPrompt, original: defaults.pa, example: paExample,
      description: tr("写下沟通风格、主动回应和分工方式。主对话和核实后的答复都会使用它。", "Describe your preferred tone, when to reach out and how to delegate. Applies to chat and follow-up replies."),
      note: tr("留空使用 Pasa 内置指令。派活格式、工具限制和可用成员由系统提供。", "Leave blank for Pasa’s instructions. The host supplies the task format, tool restrictions and Worker list."),
    },
    {
      id: "shadow", name: tr("影子", "Shadow"), label: "Shadow", symbol: "shadow", model: edits, key: "shadowPrompt",
      saved: current.settings.shadowPrompt, original: defaults.shadow, example: shadowExample,
      description: tr("写下核对资料的方法、需要告诉 PA 的疑点和定时汇报的语气。", "Describe how to check sources, what to flag to PA and the tone for scheduled reports."),
      note: tr("留空时，影子仍按内置指令观察新消息、复核 Worker 回报。填写后也用于定时汇总和有本地依据的专项核实。", "By default Shadow observes messages and reviews results. Your instructions also apply to scheduled summaries and checks against local evidence."),
    },
  ];
  const role = roles.find(r => r.id === only);
  if (!role) return [hint(tr("请先选择主 Agent 或影子。", "Select PA or Shadow first."))];

  const { header, picker } = avatarEditor({ el, div, hint }, role.id === "pa" ? "Pasa" : role.name,
    roleAvatar(edits, role.id), key => {
      if (!current.settings[role.id].avatar && key === roleAvatar(current.settings, role.id)) delete edits[role.id].avatar;
      else edits[role.id].avatar = key;
      updateFooter();
    });
  const input = el("textarea", "prompt-text");
  input.name = role.key;
  input.value = role.model[role.key];
  input.placeholder = tr("例如\n", "Example\n") + role.example;
  input.setAttribute("aria-label", role.name + tr("启动 Prompt", "Startup prompt"));
  input.spellcheck = false;
  const meter = hint("");
  const indicator = el("span", "badge");
  const insert = button("link", () => replace(role.example), tr("填入示例", "Use example"));
  const restore = button("link", () => replace(role.original), tr("恢复默认", "Reset to default"));
  restore.title = tr("将此角色的草稿恢复为启动模板中的指令，保存后生效", "Reset this draft to the startup profile. Save to apply.");
  function replace(value) {
    input.value = value;
    update(value);
    input.focus();
  }
  function update(value) {
    role.model[role.key] = value;
    const modified = value !== role.saved;
    indicator.textContent = modified ? tr("未保存", "Unsaved") : value.trim() ? tr("已配置", "Configured") : tr("默认行为", "Default behavior");
    indicator.className = "badge" + (modified ? " warn" : value.trim() ? " busy" : "");
    insert.hidden = !!value.trim();
    restore.disabled = value === role.original;
    meter.textContent = value.length.toLocaleString("en-US") + " / 16,000";
    meter.classList.toggle("danger", value.length > 16000);
    input.setCustomValidity(value.length > 16000 ? tr("启动 Prompt 最多 16000 个字符，请缩短后再保存。", "Shorten the startup prompt to 16,000 characters or fewer.") : "");
    updateFooter();
  }
  input.oninput = () => update(input.value);
  input.onkeydown = event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!input.form.querySelector(".config-footer .primary").disabled) input.form.requestSubmit();
    }
  };
  // First render should not normalize other fields or mutate a saved multi-line value.
  const panel = div("prompt-pane",
    div("role-appearance", header, picker),
    runtime && div("role-runtime", runtime),
    div("prompt-head", el("h2", "", role.name), indicator, div("grow"), insert, restore),
    el("p", "prompt-intro", role.description),
    div("prompt-writing", input, div("prompt-meter", hint(tr("⌘ / Ctrl + S 保存", "⌘ / Ctrl + S to save")), meter)),
    div("prompt-note", icon("info"), hint(role.note)),
    role.id === "shadow" && !edits.shadow.reactive &&
      div("prompt-note", link("shadow", tr("并行观察与复核已关闭，可在 影子策略中开启", "Observation and review are off. Enable them in Shadow policy."), icon("arrow"))));
  update(role.model[role.key]);
  return [div("prompt-board", panel),
    div("prompt-caption", hint(tr("头像保存后立即生效。运行时和指令在重载后生效。指令会发送给对应运行时，请勿写入密钥。", "Avatar changes take effect as soon as you save. Reload to apply runtime and prompt changes. Instructions go to the selected runtime. Keep secrets out.")))];
}
