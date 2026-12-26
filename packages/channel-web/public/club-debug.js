import { t as tr } from "./i18n.js";
// No prompt bodies in the ordinary trace and state streams.
export async function debugRequest(input) {
  const response = await fetch("/api/debug", {
    method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(tr("调试服务不可用", "Debug service unavailable"));
  return response.json();
}

export function renderDebugSetting(root, ctx) {
  const { el, div, icon, hint, button, toast, refresh } = ctx;
  const state = ctx.data.debug;
  const key = JSON.stringify(state || null);
  if (root.dataset.state === key) return;
  root.dataset.state = key;
  const enabled = state?.enabled === true;
  const toggle = button("debug-switch", async () => {
    toggle.disabled = true;
    try {
      const next = await debugRequest({ action: "set", enabled: !enabled });
      renderDebugSetting(root, { ...ctx, data: { debug: next } });
      toast(next.enabled ? tr("调试已开启，下一轮起记录输入与输出", "Debug mode enabled. Recording starts next turn.") : tr("调试已关闭，已有记录按原期限清理", "Debug mode disabled. Existing records will expire as scheduled."));
      refresh();
    } catch {
      toggle.disabled = false;
      toast(tr("调试设置未能保存，请检查本机服务。", "Could not save debug settings. Check the local service."));
    }
  }, el("i"));
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(enabled));
  toggle.setAttribute("aria-label", tr("调试模式", "Debug mode"));
  toggle.disabled = !state;
  root.replaceChildren(div("debug-row", div("debug-mark", icon("debug")),
    div("grow", div("debug-title", el("h2", "", tr("调试模式", "Debug mode")),
      hint(!state ? tr("存储插件不支持", "Storage plugin unsupported") : enabled ? tr("正在记录", "Recording") : tr("已关闭", "Off"))),
      el("p", "", tr("在运行轨迹中展开每轮，查看系统指令、实际输入和最终输出。", "Expand a turn in the trace to see its system instructions, actual input and final output."))), toggle),
    state && div("debug-policy", icon("clock"), el("span", "",
      state.persistent ? tr("立即生效，重启后保留。记录保存在本机，满 7 天自动清理。", "Takes effect now and survives restarts. Local records expire after 7 days.") :
        tr("当前使用临时数据库，最多保留 7 天，退出后设置和记录都会清空。", "Temporary database. Settings and records are cleared on exit. Records expire after 7 days at most."),
      tr("内容可能包含消息和记忆，常见凭据会遮盖。", " May include messages and memories. Common credentials are masked."))));
}

const labels = { completed: tr("已结束", "Ended"), running: tr("运行中", "Running"), failed: tr("调用失败", "Call failed"), interrupted: tr("已中断", "Interrupted") };

// Only the host's complete PA envelope is structured. Decode each field once, as text.
const envelope = /^<system-reminder>\n([^<>]*)\n<\/system-reminder>\n<(user|scheduled|startup)-message>([^<>]*)<\/\2-message>$/;
const sources = { user: tr("用户原话", "Original message"), scheduled: tr("定时任务", "Schedules"), startup: tr("启动消息", "Startup message") };
const decode = value => value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
export function messageParts({ actor, input }) {
  if (actor !== "pa" || typeof input !== "string" || /&(?!amp;|lt;|gt;)/.test(input)) return;
  const match = envelope.exec(input);
  if (match) return { label: sources[match[2]], message: decode(match[3]), reminder: decode(match[1]) };
}

function turnBody(root, ctx, data) {
  const { el, div, hint, button, toast, badge, icon } = ctx;
  function block(label, value, empty, parts) {
    const copy = button("link", async () => {
      try { await navigator.clipboard.writeText(value); toast(tr("已复制", "Copied") + label); }
      catch { toast(tr("请选中正文手动复制。", "Select the text and copy it manually.")); }
    }, parts ? tr("复制原始输入", "Copy raw input") : tr("复制", "Copy"));
    return div("turn-part", div("turn-label", el("strong", "", label), hint(value.length.toLocaleString() + tr(" 字符", " characters")),
      div("grow"), value && copy), parts ? [
        div("turn-field turn-message", el("strong", "", parts.label), el("pre", "", parts.message)),
        div("turn-field", el("strong", "", tr("宿主注入", "Host context")), el("pre", "", parts.reminder)),
        el("details", "turn-raw", el("summary", "", icon("down"), tr("原始输入", "Raw input")), el("pre", "", value)),
      ] : value ? el("pre", "", value) : hint(empty));
  }
  root.replaceChildren(div("turn-meta", badge(tr("输入与输出", "Input & output"), "busy"), hint(data.runtime || tr("未报告运行时", "Runtime not reported")),
    data.model && hint(tr("请求模型 · ", "Requested model · ") + data.model), data.effort && hint(tr("请求推理强度 · ", "Requested reasoning effort · ") + data.effort),
    hint(data.historyBranch ? tr("从历史分支续接", "Continued on a history branch") : data.resume ? tr("续接会话", "Resumed session") : tr("新会话", "New session")),
    hint(data.tools === "none" ? tr("禁用工具", "Tools disabled") : tr("运行时工具策略", "Runtime tool policy")),
    hint(labels[data.status]), data.redacted && badge(tr("已脱敏", "Redacted"), "warn")),
    block(tr("系统指令", "System instructions"), data.instructions, tr("本轮未单独传递系统指令。", "No separate system instructions for this turn.")),
    block(tr("本轮输入", "Turn input"), data.input, tr("本轮没有文本输入。", "No text input for this turn."), messageParts(data)),
    block(tr("最终输出", "Final output"), data.output, data.status === "running" ? tr("等待最终输出…", "Waiting for final output…") : tr("未收到完整的最终输出。", "No complete final output received.")),
    hint(tr("显示 Pasa 与运行时之间的实际内容，包含解析前的控制块。运行时内部追加的提示和隐藏推理不可见。", "Shows what Pasa sent and received, including control blocks before parsing. Internal runtime prompts and hidden reasoning are unavailable.")));
}

// Keep the expanded body through live trace redraws. Closing the row releases it.
export function attachTurn(node, turn, ctx, target = node, previous) {
  if (!ctx.data.debug) return;
  const { div, hint, link, button } = ctx;
  const key = JSON.stringify([turn.traceId, turn.spanId, turn.phase]);
  const prior = previous?.querySelector(".turn-content");
  const body = prior?.dataset.loaded === key ? prior : div("turn-content");
  target.append(body);
  let request;
  async function read() {
    if (!node.open || request || body.dataset.loaded === key) return;
    if (turn.sessionId === null) {
      body.replaceChildren(hint(tr("会话未建立，没有向运行时提交这轮内容。", "No session opened. This turn was never submitted.")));
      return;
    }
    const current = request = {};
    body.replaceChildren(hint(tr("正在读取本轮输入与输出…", "Loading turn input and output…")));
    try {
      const result = await debugRequest({ action: "read", traceId: turn.traceId, spanId: turn.spanId });
      if (current !== request || !node.open) return;
      if (result.turn) {
        turnBody(body, ctx, result.turn);
        if (result.turn.status !== "running") body.dataset.loaded = key;
      } else {
        if (turn.phase !== "started") body.dataset.loaded = key;
        body.replaceChildren(div("turn-meta", hint(tr("本轮没有可用的调试记录，可能未开启或已超过 7 天。", "No debug record for this turn. Recording may have been off, or the record may have expired after 7 days.")),
          link("settings", tr("调试设置", "Debug settings"))));
      }
    } catch {
      if (current === request) body.replaceChildren(hint(tr("读取调试记录失败。", "Could not load the debug record.")), button("link", read, tr("重试", "Retry")));
    } finally {
      if (current === request) request = undefined;
    }
  }
  node.addEventListener("toggle", () => {
    if (node.open) void read();
    else {
      request = undefined;
      delete body.dataset.loaded;
      body.replaceChildren();
    }
  });
  if (node.open) void read();
}

export function turnPanel(turn, ctx, { title } = {}) {
  const { el, icon } = ctx;
  const panel = el("details", "turn-panel", el("summary", "", icon("down"), title || tr("输入与输出", "Input & output")));
  attachTurn(panel, turn, ctx);
  return panel;
}
