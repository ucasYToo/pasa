import { t, locale } from "./i18n.js";
import { panePath, displayId } from "./club-model.js";

// Only the host's trace root can identify a webhook. Use the corresponding
// process-local input when present, never today's potentially edited prompt.
export function webhookInputs(data, traces) {
  const bySpan = new Map((data.paInputs || []).filter(m => m.kind === "webhook").map(m => [m.spanId, m]));
  const inputs = new Map();
  for (const e of traces) {
    if (e.plugin !== "webhook" || e.actor !== "user" || e.operation !== "message" || e.phase !== "started" || e.parentSpanId || e.jobId) continue;
    const m = bySpan.get(e.spanId);
    const source = m?.traceId === e.traceId ? m : undefined;
    inputs.set(e.spanId, { kind: "webhook", title: ["Webhook", source?.name].filter(Boolean).join(" · "),
      name: source?.name, text: source?.text, at: e.occurredAt, spanId: e.spanId, traceId: e.traceId });
  }
  return inputs;
}

// Copyable examples use the caller's environment, never a live credential,
// user-authored prompt or other field that could be interpreted as shell input.
export function exampleRequest({ provider, dynamic }, url) {
  if (!/^https?:\/\/[a-z0-9.:_\[\]-]+\/webhooks\/[a-f0-9]{32}$/i.test(url)) throw new TypeError("Invalid webhook URL");
  if (provider === "github") return `node --input-type=module <<'JS'
import { createHmac, randomUUID } from 'node:crypto';
const body = JSON.stringify({
  action: 'completed', repository: { full_name: 'example/app' },
  workflow_run: { id: Date.now(), name: 'CI', conclusion: 'failure', head_branch: 'main' }
});
const signature = createHmac('sha256', process.env.PASA_WEBHOOK_SECRET).update(body).digest('hex');
const res = await fetch('${url}', {
  method: 'POST', body,
  headers: {
    'Content-Type': 'application/json',
    'X-GitHub-Event': 'workflow_run',
    'X-GitHub-Delivery': randomUUID(),
    'X-Hub-Signature-256': 'sha256=' + signature
  }
});
console.log(res.status, await res.text());
JS`;
  const payload = dynamic ? ` \\\n  -H 'Content-Type: application/json' \\\n  --data '{"prompt":"Review this update","data":{"status":"ready"}}'` : "";
  return `printf 'Authorization: Bearer %s\\n' "$PASA_WEBHOOK_SECRET" |
  curl -i -X POST '${url}' -H @-${payload}`;
}

const steps = {
  pending: ["grey", t("已接收", "Received")],
  processing: ["blue", t("处理中", "Processing")],
  completed: ["green", t("PA 已处理", "Handled by PA")],
  failed: ["red", t("处理失败", "Failed")],
};
const githubPrompt = t("请分析这次 GitHub Actions 失败，说明有依据的原因和下一步排查建议。", "Review this GitHub Actions failure. Explain what the evidence shows and suggest the next diagnostic step.");
const providerName = provider => provider === "github" ? "GitHub Actions" : t("通用 POST", "Generic POST");

export function createWebhooks({ div, el, icon, link, button, toast, fill }) {
  const hint = text => el("span", "pp-muted", text);
  const field = (label, input) => el("label", "schedule-field", label, input);
  const rows = div("hook-rows");
  const recent = div("hook-history");
  const connection = div("hook-connection");
  const editor = div("hook-editor");
  const error = div("schedule-error");
  error.setAttribute("role", "alert");
  const secret = div("hook-secret");
  const head = (title, ...controls) => div("hook-head", el("h2", "grow", title), controls);
  const list = div("pp-surface", head(t("Webhook 列表", "Webhooks"), button("pp-secondary", () => select(""), icon("add"), t("新建", "New"))),
    rows, button("pp-link hook-chat", () => fill(t("创建一个 Webhook，在 GitHub Actions 失败时帮我分析原因，只通知 Web。", "Create a webhook to review failed GitHub Actions runs and notify me only on Web.")),
      icon("chat"), t("用对话创建", "Create in chat")));
  const panel = div("hook-board", div("", list, div("pp-surface", head(t("最近事件", "Recent events"),
    button("pp-link", () => refresh(true), icon("refresh"), t("刷新", "Refresh"))), recent)),
    div("pp-surface hook-main", secret, connection, editor, error));
  let snapshot, selected, busy = false, dirty = false, loading = false, request = 0;
  let editorKey, listKey, historyKey;
  const active = () => location.hash === "#tasks/webhook";

  function select(id) {
    if (!snapshot || busy || (dirty && !confirm(t("放弃未保存的修改？", "Discard unsaved changes?")))) return;
    selected = id;
    dirty = false;
    editorKey = undefined;
    error.textContent = "";
    secret.replaceChildren();
    render();
    if (!id) editor.querySelector("input")?.focus();
  }

  function copyButton(content, label, cls) {
    return button(cls, async () => {
      try {
        await navigator.clipboard.writeText(content.value);
        toast(t("已复制", "Copied"));
      } catch {
        content.focus();
        content.select();
        toast(t("请手动复制选中内容。", "Copy the selected text manually."));
      }
    }, label);
  }

  function copy(value, label, masked = false) {
    const content = Object.assign(el("input", "pp-control mono"), {
      readOnly: true, value, type: masked ? "password" : "text", autocomplete: "off",
    });
    content.setAttribute("aria-label", label);
    const reveal = masked && button("pp-link", () => {
      content.type = content.type === "password" ? "text" : "password";
      reveal.textContent = content.type === "password" ? t("显示", "Show") : t("隐藏", "Hide");
    }, t("显示", "Show"));
    return div("hook-copy", content, reveal, copyButton(content, label, "pp-secondary"));
  }

  function showSecret(value) {
    const dismiss = () => secret.replaceChildren();
    window.addEventListener("hashchange", dismiss, { once: true });
    secret.replaceChildren(div("pp-ops", el("strong", "grow", t("密钥仅显示这一次，请妥善保存", "Save this secret now. It’s shown only once.")),
      button("pp-link", dismiss, t("关闭", "Dismiss"))), copy(value, t("复制密钥", "Copy secret"), true));
    secret.scrollIntoView({ block: "nearest" });
  }

  async function refresh(force = false) {
    if (loading || busy || !active()) return;
    const ticket = ++request;
    loading = true;
    try {
      const response = await fetch("/api/webhooks");
      if (!response.ok) throw new Error();
      const state = await response.json();
      if (ticket !== request || !active()) return;
      if (!dirty && !selected && !snapshot?.hooks.length) selected = state.hooks[0]?.id;
      snapshot = state;
      if (force) error.textContent = "";
      render();
    } catch {
      if (ticket === request) error.textContent = t("无法读取 Webhook，请检查服务并刷新。", "Could not load webhooks. Check the service and refresh.");
    } finally { loading = false; }
  }

  async function act(body) {
    if (busy) return;
    ++request;
    panel.inert = busy = true;
    error.textContent = "";
    try {
      const response = await fetch("/api/webhooks", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const { secret: key, id, eventId, error: detail, ...state } = await response.json();
      if (!response.ok) {
        error.textContent = detail || t("未能应用操作，请核对配置。", "Action failed. Check the configuration.");
        return;
      }
      snapshot = state;
      if (body.action === "save") selected = id || body.hook.id;
      if (body.action === "delete") selected = undefined;
      dirty = false;
      if (body.action !== "test") {
        secret.replaceChildren();
        editorKey = undefined;
      }
      render();
      if (key && active()) showSecret(key);
      else if (key) toast(t("请回到 Webhook 轮换并保存新密钥。", "Return to Webhooks and rotate the secret to get a new one."));
      else if (eventId) toast(t("测试事件已接收，请在最近事件中查看进度。", "Test event received. Follow progress in Recent events."));
      else toast(t("已更新 Webhook", "Webhook updated"));
    } catch {
      error.textContent = t("未能确认操作结果，请刷新核对后再试。", "Could not confirm the result. Refresh before trying again.");
    } finally { panel.inert = busy = false; }
  }

  function renderConnection(hook) {
    connection.replaceChildren();
    if (!hook) return;
    const { id, enabled, claimable, name } = hook;
    const url = location.origin + "/webhooks/" + encodeURIComponent(id);
    const sample = Object.assign(el("textarea", "mono"), { readOnly: true, value: exampleRequest(hook, url), rows: hook.provider === "github" ? 10 : 4 });
    sample.setAttribute("aria-label", t("测试请求", "Sample request"));
    const test = button("pp-secondary", () => act({ action: "test", id }), icon("play"), t("发送测试事件", "Send test event"));
    test.disabled = !enabled;
    const rotate = button("pp-link", () => {
      if (confirm(t("轮换后旧密钥将立即失效，继续吗？", "Rotating immediately invalidates the previous secret. Continue?"))) act({ action: "rotate", id });
    }, t("轮换密钥", "Rotate secret"));
    const remove = button("pp-link pp-cancel", () => {
      if (confirm(t(`删除 Webhook「${name}」？调用方将无法继续使用此地址。`, "Delete “{0}”? Callers will lose access to this URL.", name))) act({ action: "delete", id });
    }, t("删除", "Delete"));
    connection.append(div("pp-ops", el("h2", "grow", name),
      button("pp-link", () => act({ action: enabled ? "disable" : "enable", id }), enabled ? t("暂停", "Pause") : t("启用", "Enable")), rotate, remove),
      copy(url, t("复制 URL", "Copy URL")),
      hint(t("外部服务请用 HTTPS 反向代理，只转发此路径。", "For external services, use an HTTPS reverse proxy forwarding only this path.")),
      claimable ? button("pp-primary", () => act({ action: "claim", id }), t("领取一次性显示的密钥", "Reveal secret once")) : "",
      el("details", "hook-example", el("summary", "", t("测试请求", "Sample request"), " · ", hook.provider === "github" ? "Node.js" : "curl"),
        hint(t("在终端设置环境变量 PASA_WEBHOOK_SECRET，再复制运行。", "Set PASA_WEBHOOK_SECRET in your terminal, then copy and run this example.")), sample,
        copyButton(sample, t("复制请求", "Copy request"), "pp-link")),
      div("pp-ops", test, hint(t("测试会触发 PA，并按已保存的配置通知。", "Tests trigger PA and use the saved notification settings."))));
  }

  function renderEditor(hook) {
    const { workers, recipients } = snapshot;
    const name = Object.assign(el("input", "pp-control"), { required: true, value: hook?.name || "", maxLength: 80,
      placeholder: t("例如，构建提醒", "e.g. Build alerts") });
    const provider = el("select", "pp-control");
    for (const id of ["generic", "github"]) provider.add(new Option(providerName(id), id));
    provider.value = hook?.provider || "generic";
    provider.disabled = !!hook;
    const prompt = Object.assign(el("textarea", "pp-control"), { required: true, value: hook?.prompt || "", maxLength: 4000,
      placeholder: t("事件到达时，要主 Agent 做什么？", "What should PA do when the event arrives?") });
    const dynamic = Object.assign(el("input"), { type: "checkbox", checked: !!hook?.dynamic });
    const toggle = el("label", "schedule-repeat", dynamic, t("允许请求附带 prompt 和 data", "Allow prompt and data in the request"));
    const note = hint("");
    function explain() {
      const github = provider.value === "github";
      toggle.hidden = github;
      note.textContent = github
        ? t("在 GitHub 中选择 Workflow runs、application/json 并填入密钥。仅接收已结束且失败的运行。", "In GitHub, choose Workflow runs and application/json, then enter the secret. Only completed failures are accepted.")
        : dynamic.checked ? t("附带的 JSON 仅作为外部资料，不能更改授权或通知去向。", "JSON is external input. It cannot change permissions or recipients.")
          : t("使用 Bearer 密钥发送空 POST，仅执行预设指令。", "Send an empty POST with a Bearer token to trigger the preset alone.");
    }
    provider.onchange = () => {
      if (provider.value === "github" && !prompt.value) prompt.value = githubPrompt;
      else if (provider.value === "generic" && prompt.value === githubPrompt) prompt.value = "";
      explain();
    };
    dynamic.onchange = explain;
    explain();
    const worker = el("select", "pp-control");
    worker.add(new Option(t("仅主 Agent", "PA only"), ""));
    for (const item of workers) worker.add(new Option(item.name + t(" · 只读", " · Read only"), item.id));
    if (hook?.workerId && !workers.some(w => w.id === hook.workerId))
      worker.add(new Option(hook.workerId + t(" · 不可用", " · Unavailable"), hook.workerId));
    worker.value = hook?.workerId || "";
    const choices = recipients.map(item => {
      const checked = (hook?.recipients || ["web"]).includes(item.id);
      const control = Object.assign(el("input"), { type: "checkbox", value: item.id, checked });
      const label = item.id === "web" ? t("本机 Web", "Local Web")
        : item.name.replace(/^微信 · /, t("微信 · ", "WeChat · ")).replace(/^飞书 · /, t("飞书 · ", "Feishu · "));
      return el("label", "schedule-repeat", control, label);
    });
    const save = el("button", "pp-primary", hook ? t("保存修改", "Save changes") : t("创建并启用", "Create and enable"));
    const reset = button("pp-link", () => select(selected), t("放弃修改", "Discard changes"));
    reset.hidden = true;
    save.disabled = !!hook;
    const form = el("form", "", div("pp-ops", el("h2", "", hook ? t("配置", "Configuration") : t("新建 Webhook", "New webhook"))),
      div("hook-fields", field(t("名称", "Name"), name), field(t("来源", "Provider"), provider)),
      field(t("预设指令", "Preset prompt"), prompt), div("hook-input", toggle, note),
      field(t("允许 PA 委托的 Worker", "Delegation permission"), worker),
      el("fieldset", "schedule-recipients", el("legend", "", t("通知接收人", "Notify")), div("schedule-choices", choices)),
      div("pp-ops", hook && hint(t("修改配置后，尚未处理的事件会失效。", "Changes invalidate pending events.")), div("grow"), reset, save));
    form.oninput = () => { dirty = true; reset.hidden = save.disabled = false; connection.inert = true; };
    form.onsubmit = e => {
      e.preventDefault();
      const targets = choices.map(label => label.firstChild).filter(c => c.checked).map(c => c.value);
      if (!targets.length) { error.textContent = t("请至少选一个接收人。", "Select at least one recipient."); return; }
      act({ action: "save", hook: {
        ...(hook && { id: hook.id }), name: name.value.trim(), provider: provider.value, prompt: prompt.value.trim(),
        dynamic: provider.value === "generic" && dynamic.checked, ...(worker.value && { workerId: worker.value }),
        recipients: targets, enabled: hook?.enabled ?? true,
      } });
    };
    editor.replaceChildren(form);
  }

  function render() {
    const { hooks, workers, recipients, events } = snapshot;
    if (selected == null || selected && !hooks.some(h => h.id === selected) && !dirty) selected = hooks[0]?.id || "";
    const key = JSON.stringify([selected, hooks]);
    if (listKey !== key) {
      listKey = key;
      rows.replaceChildren(...hooks.map(h => {
        const badge = el("span", "pp-status " + (h.enabled ? "pp-green" : "pp-grey"), h.enabled ? t("已启用", "Enabled") : t("已暂停", "Paused"));
        const item = button("hook-item", () => select(h.id), div("grow", el("strong", "", h.name),
          hint(h.claimable ? t("待领取密钥", "Secret ready to collect") : providerName(h.provider))), badge);
        item.setAttribute("aria-pressed", String(selected === h.id));
        return item;
      }));
      if (!hooks.length) rows.append(hint(t("将构建失败等外部事件交给主 Agent，结果发往指定的渠道。", "Send external events like CI failures to PA and choose where results go.")));
    }
    const hook = hooks.find(h => h.id === selected);
    const next = JSON.stringify([hook, workers, recipients]);
    if (!dirty && editorKey !== next) {
      secret.replaceChildren();
      editorKey = next;
      connection.inert = false;
      renderConnection(hook);
      renderEditor(hook);
    }
    const history = JSON.stringify(events);
    if (historyKey === history) return;
    historyKey = history;
    recent.replaceChildren(...events.slice(0, 10).map(event => {
      const [color, label] = steps[event.status] || steps.pending;
      const trace = link(panePath("pa", "trace") + "/" + encodeURIComponent(event.traceId), icon("traces"), t("轨迹", "Trace"));
      trace.className = "pp-link";
      const job = event.jobId && link("tasks/" + encodeURIComponent(event.jobId), displayId(event.jobId), icon("up-right"));
      const at = new Date(event.at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
      return div("hook-event", div("pp-ops", el("strong", "grow", event.name), el("span", "pp-status pp-" + color, label)),
        el("code", "", event.id), div("pp-ops", el("time", "grow pp-muted", at), job, event.status !== "pending" && trace));
    }));
    if (!events.length) recent.append(hint(t("收到事件后，可在这里追踪处理进度。", "Follow each event here after it arrives.")));
  }

  return { panel, refresh, hasDraft: () => dirty };
}
