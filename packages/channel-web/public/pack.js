import { t, locale } from "./i18n.js";

import { active, createGraph, directions, isExpired, meshIndex, mode, presence, statusLabels } from "./mesh-graph.js";

let draft;
export const hasMeshDraft = () => !!draft;
// The global state exposes a count only. The owner opens Mesh to see the requests.
export function meshBadge(node, count) {
  const waiting = Number.isSafeInteger(count) && count > 0 ? count : 0;
  const label = waiting ? t(waiting + " 项 Mesh 请求或回复等你审批", "Mesh requests or replies awaiting your approval ({0})", waiting) : "";
  if (node.title === label) return;
  node.hidden = !waiting;
  node.title = label;
  node.setAttribute("aria-label", label);
  node.textContent = waiting ? (waiting > 99 ? "99+" : String(waiting)) : "";
}

const date = ms => new Date(ms).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
const messages = {
  transient: t("Mesh 需要持久化实例。请使用常规工作区或双实例示例，临时演示不保存配对。", "Mesh needs persistent storage. Open a regular workspace or the two-instance example instead of the temporary demo."),
  hubMismatch: t("请先加入与对方相同的注册中心，再粘贴配对邀请码。", "Join the same hub as the other node before using its pairing invitation."),
  quota: t("授权次数已用完，请向对方索取新邀请。", "You have used all requests in this grant. Ask the other node for a new invitation."),
  invalid: t("请核对名称、专用网络地址、端口或邀请码。", "Check the name, private address, port or invitation code."),
  offline: t("连接失败，请确认对端已开启 Mesh，且地址与端口可达。", "Check that the other Pasa is running Mesh and that its address and port are reachable."),
  denied: t("未获授权。请向对方索取新的邀请码。", "Access denied. Ask the other Pasa for a new invitation."),
  busy: t("节点正在忙，请稍后重试。", "This node is busy. Try again shortly."),
  expired: t("邀请或授权已过期，请重新配对。", "The invitation or grant has expired. Pair again."),
  unavailable: t("当前实例无法使用 Mesh，请检查服务和绑定地址。", "Mesh is unavailable. Check the service and its listen address."),
  discovery: t("发现服务未启动，仍可用邀请码连接。", "Discovery is unavailable. You can still connect by invitation."),
  download: t("文件下载失败，请刷新后重试。", "Could not download this file. Refresh and try again."),
  conflict: t("节点或端口冲突。请检查已有连接，同机测试请用不同端口。", "Check existing connections or try another port. Two local instances need different ports."),
};
const hubErrors = {
  invalid: t("请粘贴注册中心管理员生成的完整加入码。", "Paste the full join code from your hub administrator."),
  denied: t("注册中心拒绝了加入码，请索取新码。", "The hub rejected this join code. Ask for a new one."),
  offline: t("无法连接注册中心，请检查服务和网络。", "Could not reach the hub. Check the service and network."),
  conflict: t("节点已连接，请检查是否有其他实例使用相同节点标识。", "This node is already connected. Check for another instance using the same ID."),
};
const hubStatuses = {
  online: t("在线", "Online"), offline: t("离线", "Offline"), connecting: t("连接中", "Connecting"),
  denied: t("加入被拒绝", "Access denied"), conflict: t("连接冲突", "Connection conflict"), disabled: t("已停用", "Disabled"),
};
const statuses = {
  busy: t("对方繁忙，稍后重试", "Peer busy, retry later"),
  pending: t("待主人审批", "Owner review"), reviewing: t("PA 判断中", "PA reviewing"), rejected: t("已拒绝", "Rejected"),
  revoked: t("已撤销", "Revoked"), expired: t("已过期", "Expired"), cancelling: t("取消中", "Cancelling"),
};
const releaseLabels = {
  allow: t("直接回复已放行", "Direct reply allowed"),
  pa: t("PA 批准外发", "Reply approved by PA"),
  owner: t("主人批准外发", "Reply approved by owner"),
  shared: t("引用共享资料", "From shared sources"),
  rejected: t("已拒绝外发", "Reply withheld"),
};
const accepted = {
  owner: t("主人已允许请求", "Accepted by owner"),
  pa: t("PA 已允许请求", "Accepted by PA"),
  allow: t("请求自动放行", "Auto-accepted"),
};
const capabilities = {
  consult: t("咨询", "Consultation"),
  draft: t("撰写文本文件", "Draft a text file"),

};
const writable = t("可写", "Write");
const capabilityLabel = item => item.capability === "worker" && item.workerName ? "Worker · " + item.workerName + (item.workspaceWrite && item.policy?.dispatch !== "deny" ? " · " + writable : "") :
  item.capability === "draft" ? capabilities.draft : capabilities.consult;
const ongoing = t("长期有效", "No expiry");
const unlimited = t("不限次数", "Unlimited requests");
const isTailnetRange = ip => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
const network = ip => ip.startsWith("127.") ? t("仅本机", "This device") : isTailnetRange(ip)
  ? t("Tailscale 地址段", "Tailscale range") : t("局域网", "LAN");

// Read the routing hint only to hide irrelevant direct-address fields. The service verifies the invitation.
function usesHub(code) {
  if (!/^pasa1\.[\w-]{1,1024}$/.test(code)) return false;
  try { return !!JSON.parse(atob(code.slice(6).replaceAll("-", "+").replaceAll("_", "/"))).hubId; }
  catch { return false; }
}

function hubPanel(ctx, request, selectPeer) {
  const { div, el, button, icon, hint, badge, toast } = ctx;
  const secret = Object.assign(el("input"), {
    type: "password", autocomplete: "off", required: true, spellcheck: false,
    placeholder: t("粘贴注册中心加入码", "Paste hub join code"),
  });
  secret.setAttribute("aria-label", secret.placeholder);
  const form = el("form", "pk-inline pk-hub-form", secret, el("button", "secondary", t("加入中心", "Join hub")));
  form.autocomplete = "off";
  form.onsubmit = event => {
    event.preventDefault();
    const code = secret.value.trim();
    secret.value = "";
    if (code.startsWith("pasa1.")) {
      toast(t("这是配对邀请码，请粘贴到「连接节点 → 使用邀请码」。", "Paste this pairing invitation under Pair node → Use invitation."));
      return;
    }
    return request({ op: "hub", code });
  };
  const endpoint = el("span", "pk-note");
  const status = div("pk-line");
  const leave = button("link danger", () => request({ op: "leaveHub" }), t("离开中心", "Leave hub"));
  leave.title = t("断开转发，保留授权。", "Stop relaying and keep existing grants.");
  const setup = el("details", "pk-hub-guide", el("summary", "", t("自建注册中心", "Host a hub")),
    el("p", "", t("在服务器上启动中心。此命令监听所有 IPv4 网卡，请确认端口的可访问范围。", "Start the hub on your server. This listens on all IPv4 interfaces. Check who can reach the port.")),
    el("code", "", "pasa hub --host 0.0.0.0"),
    el("p", "", t("在同一目录另开终端，把示例域名换成节点能访问的地址，生成加入码并私下分享。", "Open another terminal in the same directory. Replace the example domain with a reachable address and share the generated join code privately.")),
    el("code", "", "pasa hub code mesh.example.com:43940"));
  const info = el("p", "pk-note");
  const devices = div("pk-hub-devices");
  const element = div("console-card pk-hub",
    div("pk-line", el("h2", "pk-label", icon("tree"), t("注册中心", "Mesh hub")), status, endpoint, div("grow"), setup, leave),
    div("pk-line", div("grow", info), form), devices);
  let previous;
  function update({ hub, enabled, nodeId }) {
    element.hidden = !enabled && !hub;
    form.hidden = !enabled || !!hub;
    if (form.hidden) secret.value = "";
    setup.hidden = !!hub;
    leave.hidden = !hub;
    const key = JSON.stringify([hub, enabled, nodeId]);
    if (key === previous) return;
    previous = key;
    devices.replaceChildren();
    endpoint.textContent = "";
    if (!hub) {
      status.replaceChildren(badge(t("可选", "Optional")));
      info.textContent = t("跨网络发现节点、通过中心转发消息。加入后，同一中心的成员能看到本机名称和标识。", "Discover nodes across networks and relay messages through a hub. Other members can see this node’s name and ID.");
      return;
    }
    const online = enabled && hub.status === "online";
    status.replaceChildren(badge(hubStatuses[hub.status], online ? "good" : hub.status === "connecting" ? "busy" : "warn"));
    endpoint.textContent = hub.host + ":" + hub.port;
    info.textContent = online
      ? t("在线节点仍需单独配对。离开中心会断开转发，保留已有授权。", "Online nodes still need a pairing invitation. Leaving stops relaying and keeps existing grants.")
      : !enabled ? t("开启 Mesh 后恢复连接。", "Turn on Mesh to reconnect.")
        : hub.status === "denied" ? t("请离开中心，使用新的加入码重新连接。", "Leave the hub and reconnect with a new join code.")
          : hub.status === "conflict" ? t("请检查是否有其他实例使用相同节点标识。", "Check for another instance using the same node ID.")
            : t("正在等待中心连接。仍可使用直连邀请。", "Waiting for a connection to the hub. Direct invitations still work.");
    if (!online) return;
    const others = hub.nodes.filter(item => item.nodeId !== nodeId);
    if (!others.length) devices.append(hint(t("暂无其他在线节点。", "No other nodes online.")));
    for (const item of others) {
      const choose = button("pk-hub-peer", () => selectPeer(item), el("i"), el("strong", "", item.name), hint(item.nodeId.slice(0, 10)), icon("arrow"));
      choose.title = t("使用 " + item.name + " 发来的配对邀请码", "Use a pairing invitation from {0}", item.name);
      devices.append(choose);
    }
  }
  return { element, update, clear() { secret.value = ""; } };
}

// Selection is explicit, even on a single-Worker host. A roster refresh never
// shares a new member just because the previous list was fully selected.
function workerPicker(ctx, input, changed) {
  const { el, div, hint } = ctx;
  const all = input("checkbox");
  const count = hint("");
  const list = div("pk-workers");
  const element = div("pk-worker", div("pk-line", el("label", "pk-check", all, t("全选", "Select all")), div("grow"), count), list);
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", t("选择要分享的 Worker", "Choose Workers to share"));
  let key, boxes = [], engines = [], readOnly;
  const ids = () => boxes.filter(box => box.checked).map(box => box.value);
  function select(checked) {
    for (const box of boxes) box.checked = checked;
    changed();
  }
  all.onchange = () => select(all.checked);
  function update(workers) {
    const next = JSON.stringify(workers);
    if (key === next) return;
    key = next;
    const prior = new Set(boxes.filter(box => box.checked).map(box => box.signature));
    boxes = workers.map(({ id, runtime, workspaceWrite }) => {
      const signature = JSON.stringify([id, runtime, workspaceWrite]);
      return input("checkbox", { value: id, signature, checked: prior.has(signature) });
    });
    engines = workers.map(worker => ({ worker, badge: el("span", "pk-engine") }));
    readOnly = undefined;
    list.replaceChildren(...workers.map((worker, i) => {
      boxes[i].onchange = changed;
      return el("label", "pk-worker-option", boxes[i], el("strong", "", worker.name), hint(worker.id),
        engines[i].badge);
    }));
  }
  function show(share, consultOnly) {
    if (consultOnly !== readOnly) {
      readOnly = consultOnly;
      for (const { worker, badge } of engines) {
        const label = readOnly ? ctx.badge(t("只读", "Read-only"), "neutral") : worker.workspaceWrite && ctx.badge(writable, "warn");
        badge.replaceChildren(ctx.runtimeName?.(worker) || worker.runtime, ...(label ? [" ", label] : []));
      }
    }
    element.hidden = !share || !boxes.length;
    const n = ids().length;
    all.disabled = boxes.length > 100;
    all.checked = !!n && n === boxes.length;
    all.indeterminate = n > 0 && n < boxes.length;
    count.textContent = all.disabled ? t("已选 " + n + " 位，最多 100 位", "{0} selected, up to 100", n)
      : t("已选 " + n + " / " + boxes.length, "{0} of {1} selected", n, boxes.length);
    return n > 0 && n <= 100;
  }
  return { element, update, show, ids, reset: () => select(false) };
}

const permissions = {
  deny: t("禁止", "Deny"), allow: t("直接允许", "Allow"), pa: t("PA 自主判断", "PA decides"), owner: t("主人审批", "Owner approval"),
};
const axes = { consult: t("咨询", "Consultation"), dispatch: t("任务委托", "Task delegation"), reply: t("回复外发", "Outbound replies") };
const replyModes = {
  allow: t("直接回复", "Reply directly"), pa: t("PA 判断", "PA decides"), owner: t("主人审核", "Owner review"),
};
const replyHelp = {
  allow: t("仅用于可信节点。请求获准后，PA 直接发回所有可分享的结果，包括翻译和总结，无需再次审核。", "Use for trusted nodes. Once a request is accepted, PA sends all shareable results, including translations and summaries, without further review."),
  pa: t("PA 按本机规则决定发送、拒绝或交你审核。拿不准时会请你审核。", "PA follows your rules to send or withhold replies and asks you to review uncertain cases."),
  owner: t("每条回复都需你审核，包括直接引用的共享原文。", "You review every reply before sending, even a direct quote from shared material."),
};
const defaults = { consult: "allow", dispatch: "deny", reply: "owner" };
const replyMode = value => Object.hasOwn(replyModes, value) ? value : defaults.reply;
const replyLabel = value => t("外发 · ", "Replies · ") + replyModes[replyMode(value)];

// Scope is selected separately. Changing a policy never adds another Worker.
function policyEditor(ctx, policy, changed) {
  const { el, div, hint } = ctx;
  function selector(key, options = permissions) {
    const select = el("select", "mx-" + key, ...Object.entries(options).map(([id, label]) => new Option(label, id)));
    select.setAttribute("aria-label", axes[key]);
    select.onchange = () => { describe(); changed?.(); };
    return select;
  }
  const consult = selector("consult"), dispatch = selector("dispatch"), reply = selector("reply", replyModes);
  const rules = Object.assign(el("textarea"), { rows: 3, maxLength: 2000,
    placeholder: t("允许测试和查询。公开资料可直接翻译，涉及客户信息先问我。", "Allow tests and questions. Send translations of public material. Ask me about customer data."),
  });
  const ruleField = el("label", "pk-field", t("PA 判断规则 · 仅本机可见", "PA rules · private to this node"), rules);
  const note = hint("");
  note.setAttribute("aria-live", "polite");
  const requests = div("mx-pair",
    el("label", "pk-field", axes.consult, consult),
    el("label", "pk-field", axes.dispatch, dispatch));
  const element = div("mx-policy", requests, el("label", "pk-field mx-reply-field", axes.reply, reply), note, ruleField);
  function describe() {
    ruleField.hidden = reply.value !== "pa" && (requests.hidden || ![consult.value, dispatch.value].includes("pa"));
    note.textContent = replyHelp[replyMode(reply.value)];
  }
  function reset(value) {
    consult.value = value.consult;
    dispatch.value = value.dispatch;
    reply.value = replyMode(value.reply);
    rules.value = value.rules || "";
    describe();
  }
  reset(policy);
  return { element, consult, dispatch, reset, showRequests(show) { requests.hidden = !show; describe(); }, value: () => ({
    consult: consult.value, dispatch: dispatch.value, reply: replyMode(reply.value), ...(rules.value.trim() && { rules: rules.value.trim() }),
  }) };
}

// Approval routing is independent of the channel used for ordinary notifications.
function approvalChannelPanel({ div, el, button, icon, hint, badge, toast }, request) {
  const label = t("审批私聊", "Approval chat");
  const web = t("仅 Web", "Web only");
  const select = el("select");
  select.setAttribute("aria-label", label);
  const status = div("row");
  const notice = el("p", "pk-note");
  notice.setAttribute("role", "status");
  const save = button("secondary", () => request({ op: "approvalChannel", id: select.value },
    () => toast(t("审批设置已保存", "Approval settings saved"))), t("保存审批设置", "Save approval settings"));
  const connect = el("a", "link", t("设置消息渠道", "Configure channels"));
  connect.href = "#channels";
  const element = div("mx-approval-channel",
    div("pk-line", el("strong", "pk-label", icon("channels"), label), div("grow"), status),
    hint(t("仅向选定的主人私聊发送外部请求或拟发回复的预览。日常通知渠道不变。", "Only the selected owner chat gets previews of requests and proposed replies. Regular notifications stay unchanged.")),
    select, notice, div("pk-line", connect, div("grow"), save));
  let saved, key;
  function describe() {
    const chat = saved.options.find(option => option.id === select.value);
    save.disabled = saved.id === select.value;
    function show(tag, message) {
      status.replaceChildren(save.disabled ? tag : badge(t("未保存", "Unsaved")));
      notice.textContent = message;
    }
    if (!select.value) show(badge(web), saved.options.length
      ? t("在 Mesh 的「待审批」中处理请求和拟发回复。", "Review requests and proposed replies in Mesh under Pending review.")
      : t("连接共享上下文的主人私聊后，可在这里启用 IM 审批。", "Connect an owner chat with shared context to enable IM approvals here."));
    else if (!chat) show(badge(t("已失效", "Unavailable"), "warn"),
      t("原私聊已失效。请在 Web 审批，或重新选择主人私聊。", "The previous chat is unavailable. Review on the web or select a new owner chat."));
    else if (saved.failed && saved.id === select.value) show(badge(t("发送失败", "Delivery failed"), "bad"),
      t("审批提醒发送失败。请在 Web 审批，或在私聊发送 /mesh 查看待审批项。", "Delivery failed. Review on the web or send /mesh in the private chat to see pending items."));
    else if (!chat.verified) show(badge(t("待验证", "Awaiting verification"), "warn"),
      t("请先用主人账号在这段私聊中给 PA 发一条消息。验证前仅可在 Web 审批。", "Message PA from the owner account in this chat first. Reviews stay on the web until verified."));
    else show(badge(t("已验证", "Verified"), "good"),
      t("发送 /mesh 查看待审批项。超过 480 字请用 /mesh show 编号 查看全文再审批。敏感内容仅可在 Web 查看和批准。", "Send /mesh for pending reviews. For messages over 480 characters, use /mesh show <code> to read the full text first. View and approve sensitive items on the web only."));
  }
  select.onchange = describe;
  function update(data) {
    element.hidden = !data;
    const next = JSON.stringify(data);
    if (!data || key === next) return;
    key = next;
    // A background refresh may verify a chat while the owner is still choosing one.
    const draft = saved?.id === data.id && select.value !== saved.id ? select.value : undefined;
    saved = data;
    const missing = data.unavailable || (data.id && !data.options.some(chat => chat.id === data.id));
    select.replaceChildren(new Option(web, ""),
      ...(missing ? [Object.assign(new Option(t("原私聊不可用", "Previous chat unavailable"), data.id), { disabled: true })] : []),
      ...data.options.map(chat => new Option(chat.label, chat.id)));
    select.value = draft === "" || data.options.some(chat => chat.id === draft) ? draft : data.id;
    select.disabled = !missing && !data.options.length;
    connect.hidden = !!data.options.length && !missing;
    describe();
  }
  return { element, update };
}

// Mounted on #mesh only. Scanning LAN and Tailscale always requires an explicit click.
// A service refresh must never overwrite the pairing form or duplicate a POST.
export function mountMesh(root, ctx, signedOut) {
  const { div, el, button, icon, hint, badge, link, toast } = ctx;
  const stop = new AbortController();
  const field = (label, input) => el("label", "pk-field", label, input);
  const input = (type, props = {}) => Object.assign(el("input"), { type, autocomplete: "off", ...props });
  const title = (symbol, text) => el("h2", "pk-label", icon(symbol), text);
  const note = text => el("p", "pk-note", text);
  const refresh = button("secondary mx-refresh", () => request(), icon("refresh"), el("span", "", t("刷新", "Refresh")));
  refresh.title = t("刷新", "Refresh");
  refresh.setAttribute("aria-label", refresh.title);
  const state = div("row");
  const settings = button("secondary", () => open("settings"), icon("tune"), t("本机设置", "Node settings"));
  const hubButton = button("secondary", () => open("hub"), icon("tree"), t("注册中心", "Mesh hub"));
  const pair = button("primary", () => open("pair"), icon("add"), t("连接节点", "Pair node"));
  const pending = button("mx-pending", () => {
    open("directory");
    history.scrollIntoView({ block: "start" });
  });
  const header = div("page-title", el("h1", "", "Mesh"), state, pending, div("grow"), refresh, settings, hubButton, pair);
  const alert = div("pk-alert");
  alert.setAttribute("role", "alert");
  const content = div("pk-body", hint(t("正在读取节点…", "Loading node…")));
  const warning = note("");
  const hubPanelView = hubPanel(ctx, request, item => {
    open("pair", null, null, "join");
    clearAddress();
    candidatesList.replaceChildren();
    code.focus();
    toast(t("请粘贴 " + item.name + " 发来的配对邀请码。", "Paste the pairing invitation from {0}.", item.name));
  });
  root.replaceChildren(header, alert, content);

  let current, configKey, inviteId, busy = false, requestId = 0;
  let panel, selected, direction, pairingMode = "grant";
  let focusReceipt = /^#mesh\/([a-f0-9]{32})$/.exec(location.hash)?.[1];
  function open(view, nodeId, side, tab) {
    panel = view;
    selected = nodeId;
    direction = side;
    if (tab) pairingMode = tab;
    render();
    inspector.scrollTop = 0;
    if (window.matchMedia?.("(max-width: 880px)").matches) inspector.scrollIntoView({ block: "nearest" });
  }

  async function request(action, after, polling = false) {
    if (busy) return;
    const id = ++requestId;
    if (action) {
      busy = true;
      content.inert = true;
      content.setAttribute("aria-busy", "true");
    }
    refresh.disabled = true;
    try {
      const response = await fetch("/api/mesh", {
        cache: "no-store", redirect: "error", signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]),
        ...(action && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action) }),
      });
      if (response.status === 401) return signedOut();
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(response.status === 404 ? "transient" : error.errorCode);
      }
      const snapshot = await response.json();
      if (stop.signal.aborted || id !== requestId) return;
      if (!polling) alert.textContent = "";
      // A download returns just the requested text. Never merge it into the live node or task list.
      if (action?.op === "download") {
        if (typeof snapshot.text !== "string" || !/^pasa-j\d+\.txt$/.test(snapshot.name)) throw new Error("download");
        const file = el("a");
        file.download = snapshot.name;
        file.href = URL.createObjectURL(new Blob([snapshot.text], { type: "text/plain;charset=utf-8" }));
        try { file.click(); }
        finally { setTimeout(() => URL.revokeObjectURL(file.href), 1000); }
        return;
      }
      const { code, inviteId: issuedId, candidates, tailnetIp, tailnetAvailable, ...info } = snapshot;
      if (!current || action?.op === "configure") panel = info.enabled ? "directory" : "settings";
      current = info;
      if (action?.op === "configure") {
        draft = undefined;
        configKey = undefined;
        candidatesList.replaceChildren();
        clearCode();
      }
      render();
      if (after) after({ code, issuedId, candidates, tailnetIp, tailnetAvailable });
    } catch (error) {
      if (stop.signal.aborted || id !== requestId) return;
      alert.textContent = action?.op === "download" ? messages.download :
        action?.op === "decide" && ["denied", "conflict", "expired"].includes(error.message)
          ? t("这项审批已失效，请刷新后核对最新状态。", "This review is no longer valid. Refresh to see the current status.") :
        action?.op === "hub" && Object.hasOwn(hubErrors, error.message) ? hubErrors[error.message] :
        Object.hasOwn(messages, error.message) ? messages[error.message] :
        t("无法更新 Mesh，请刷新后重试。", "Could not update Mesh. Refresh and try again.");
      if (!current) content.replaceChildren();
    } finally {
      if (id === requestId) {
        busy = false;
        refresh.disabled = content.inert = false;
        content.removeAttribute("aria-busy");
      }
    }
  }

  const name = input("text", { maxLength: 48, required: true });
  const host = el("select");
  const port = input("number", { min: 0, max: 65535, required: true });
  const discovery = input("checkbox");
  const permission = el("span");
  const guidance = note("");
  const summary = div("pk-line");
  const save = el("button", "primary");
  const reset = button("secondary", () => {
    draft = configKey = undefined;
    render();
  }, t("取消", "Cancel"));
  const editor = el("form", "pk-editor",
    div("pk-fields", field(t("节点名称", "Node name"), name), field(t("监听地址", "Listen address"), host),
      field(t("Mesh 端口", "Mesh port"), port)),
    guidance,
    el("label", "pk-check", discovery, permission),
    div("pk-line", hint(t("Mesh 和 Web 管理后台使用不同的端口。填 0 自动选取空闲端口。", "Mesh uses a separate port from the Web console. Use 0 for a free port.")),
      div("grow"), reset, save));
  const approvals = approvalChannelPanel(ctx, request);
  const server = div("console-card pk-node", summary, editor, approvals.element);
  const fields = () => ({ name: name.value.trim(), host: host.value, port: Number(port.value), discovery: discovery.checked });
  function describe() {
    const local = host.value.startsWith("127.");
    const tailnet = isTailnetRange(host.value);
    discovery.disabled = tailnet;
    discovery.parentElement.hidden = tailnet;
    if (tailnet) discovery.checked = false;
    permission.textContent = local
      ? t("允许本机的其他 Pasa 发现此节点", "Allow other Pasa instances on this computer to discover this node")
      : t("允许局域网发现此节点的名称、标识和连接地址", "Let devices on the LAN discover this name, ID and address");
    guidance.textContent = local
      ? t("直连仅限本机。只用注册中心时也可保留 127.0.0.1，端口填 0。要同机试用，请用不同目录和端口启动两份 Pasa。", "Direct connections stay on this computer. For hub-only use, keep 127.0.0.1 and use port 0. Test locally with two Pasa instances in separate folders on different ports.")
      : tailnet
        ? t("Tailscale 设备需先加入同一网络。使用邀请码连接，无需局域网广播。", "Join both devices to the same Tailscale network, then use an invitation. LAN discovery is unnecessary.")
        : t("同一局域网内的设备可通过此地址连接。只有获得邀请的节点才能委托任务。", "Devices on the LAN can reach this address. Only invited nodes can delegate tasks.");
  }
  editor.oninput = () => {
    describe();
    const next = fields();
    draft = Object.keys(next).some(key => current[key] !== next[key]) ? { nodeId: current.nodeId, ...next } : undefined;
    reset.hidden = !current.enabled && !draft;
  };
  editor.onsubmit = event => {
    event.preventDefault();
    request({ op: "configure", enabled: true, ...fields() }, () => toast(t("Mesh 设置已生效", "Mesh settings applied")));
  };
  function configure() {
    const { enabled, addresses, nodeId, name: label, host: ip, port: number, discovery: visible } = current;
    const key = JSON.stringify([enabled, current.configured, nodeId, label, ip, number, visible, addresses]);
    if (configKey === key) return;
    configKey = key;
    if (draft?.nodeId !== nodeId) draft = undefined;
    const values = draft || current;
    name.value = values.name;
    host.replaceChildren(...[...new Set([...addresses, values.host])].map(address => new Option(network(address) + " · " + address, address)));
    host.value = values.host;
    port.value = values.port;
    discovery.checked = values.discovery;
    describe();
    editor.hidden = enabled && !draft;
    reset.hidden = !enabled && !draft;
    save.textContent = enabled ? t("保存更改", "Save changes") : t("开启 Mesh", "Enable Mesh");
    const edit = button("secondary", () => { editor.hidden = false; name.focus(); }, t("编辑", "Edit"));
    const disable = button("secondary danger", () => {
      request({ op: "configure", enabled: false, name: label, host: ip, port: number, discovery: visible });
    }, t("关闭 Mesh", "Turn off Mesh"));
    const identity = div("grow", el("strong", "", enabled ? label : t("本机节点", "This node")),
      hint([enabled && ip + ":" + number, nodeId.slice(0, 10)].filter(Boolean).join("  ·  ")));
    identity.title = nodeId;
    summary.replaceChildren(div("pk-mark", icon("tree")), identity,
      ...(enabled ? [visible && badge(t("可被发现", "Discoverable"), "good"), edit, disable].filter(Boolean) : current.configured ? [disable] : []));
  }

  const inviteCode = input("text", { readOnly: true, spellcheck: false });
  inviteCode.setAttribute("aria-label", t("本机生成的一次性邀请码", "Generated one-time invitation"));
  const copyCode = button("secondary", async () => {
    try {
      await navigator.clipboard.writeText(inviteCode.value);
      toast(t("已复制，请仅私发给要授权的节点主人。", "Copied. Send privately to the intended node owner only."));
    } catch {
      inviteCode.select();
      toast(t("已选中邀请码，请手动复制。", "Invitation selected. Copy it manually."));
    }
  }, t("复制", "Copy"));
  const ticketScope = hint("");
  const issued = div("pk-ticket", div("pk-inline", inviteCode, copyCode), ticketScope,
    hint(t("10 分钟内有效，仅限一次。请私下分享，离开本页后将隐藏。", "Valid once for 10 minutes. Share privately. Leaving this page hides the code.")));
  const choices = [new Option(t("选择授权", "Set permissions"), "policy"), new Option(capabilities.draft, "draft")];
  const capability = el("select", "pk-capability", ...choices);
  capability.setAttribute("aria-label", t("本次邀请授权的能力", "Capability for this invitation"));
  capability.value = "policy";
  const policy = policyEditor(ctx, defaults, describeCapability);
  const targets = workerPicker(ctx, input, describeCapability);
  const useKnowledge = input("checkbox");
  useKnowledge.onchange = describeCapability;
  const knowledge = el("label", "pk-check", useKnowledge,
    t("咨询时可请以下 Worker 只读核对共享资料", "Let PA consult selected Workers’ shared knowledge (read-only)"));
  const hours = input("number", { min: 0, max: 8760, placeholder: ongoing });
  const limit = input("number", { min: 0, max: 10000, placeholder: unlimited });
  const summaryText = el("summary");
  const limits = el("details", "pk-limits", summaryText, div("pk-fields",
    field(t("配对后有效小时数", "Hours after pairing"), hours), field(t("最多委托次数", "Request limit"), limit)),
    hint(t("留空或填 0 表示不限制。可随时撤销授权。", "Leave blank or enter 0 for no limit. You can revoke access at any time.")));
  function limitLabels(all = false) {
    return [Number(hours.value) > 0 ? t(hours.value + " 小时", "{0} hours", hours.value) : all && ongoing,
      Number(limit.value) > 0 ? t(limit.value + " 次", "{0} requests", limit.value) : all && unlimited].filter(Boolean);
  }
  function describeLimits() {
    summaryText.textContent = [t("授权限制", "Grant limits"), ...limitLabels()].join(" · ");
  }
  limits.oninput = describeLimits;
  describeLimits();
  const via = el("select", "pk-via", new Option(t("经中心", "Via hub"), "hub"), new Option(t("直连", "Direct"), "direct"));
  via.setAttribute("aria-label", t("本次邀请的连接方式", "Invitation route"));
  via.value = "direct";
  let hubId;
  const scope = hint("");
  scope.setAttribute("aria-live", "polite");
  function describeCapability() {
    const legacy = capability.value === "draft";
    const { consult, dispatch } = policy.value();
    knowledge.hidden = legacy || consult === "deny" || !current.workers?.length;
    if (knowledge.hidden) useKnowledge.checked = false;
    const share = !legacy && (dispatch !== "deny" || useKnowledge.checked);
    policy.showRequests(!legacy);
    const selected = targets.show(share, dispatch === "deny");
    invite.disabled = (via.value === "hub" && current.hub?.status !== "online") ||
      (legacy ? !current.canAccept : !share && consult === "deny" || share && !selected);
    scope.className = share ? "hint pk-share-note" : "hint";
    if (share && !current.workers?.length) {
      scope.textContent = t("请先在 Pasa Club 创建可分享的 Worker。", "Create a shareable Worker in Pasa Club first.");
    } else if (!legacy && !share && consult === "deny") {
      scope.textContent = t("至少开放一项能力才能邀请。", "Enable at least one capability to invite a node.");
    } else {
      scope.textContent = [
        legacy && t("仅返回 UTF-8 文本文件。", "Only a UTF-8 text file is returned."),
        !legacy && consult !== "deny" && t("PA 可引用自己的 memory/notes/mesh.md。", "PA can quote its memory/notes/mesh.md."),
        share && t("只读 Worker 可检索自己的 memory/notes/mesh.md 和工作区 mesh/ 下的共享文件，含子目录。", "Read-only Workers can search their memory/notes/mesh.md and shared files under mesh/, including subfolders."),
        share && dispatch !== "deny" && t("仅邀请可信节点。完整权限沿用各成员的工作区和工具权限。", "Invite only trusted nodes. Full access uses each Worker’s workspace and tool permissions."),
      ].filter(Boolean).join(" ");
    }
  }
  capability.onchange = via.onchange = describeCapability;
  const invite = button("primary", () => {
    if (invite.disabled) return;
    for (const field of [hours, limit]) {
      if (field.validity && !field.validity.valid) {
        limits.open = true;
        return field.reportValidity();
      }
    }
    const selectedPolicy = policy.value();
    const { reply, rules } = selectedPolicy;
    const legacy = capability.value === "draft";
    const workerIds = selectedPolicy.dispatch === "deny" && !useKnowledge.checked ? [] : targets.ids();
    return request({ op: "invite", via: via.value,
      ...(legacy ? { capability: "draft", reply, ...(reply === "pa" && rules && { rules }) }
        : { policy: selectedPolicy, workerIds, ...(useKnowledge.checked && { consultWorkers: true }) }),
      ...(Number(hours.value) > 0 && { hours: Number(hours.value) }),
      ...(Number(limit.value) > 0 && { limit: Number(limit.value) }),
    }, ({ code, issuedId }) => {
      inviteCode.value = code;
      inviteId = issuedId;
      ticketScope.textContent = [t("配对后授权", "Access after pairing"), replyLabel(reply), ...limitLabels(true)].join(" · ");
      issued.hidden = false;
      picker.hidden = true;
    });
  }, icon("add"), t("生成邀请码", "Create invitation"));
  const picker = div("pk-pick", div("pk-inline", capability, via), policy.element, knowledge, targets.element, scope, div("pk-line pk-actions", limits, invite));

  function clearCode() {
    if (inviteId) {
      capability.value = "policy";
      useKnowledge.checked = false;
      policy.reset(defaults);
      hours.value = limit.value = "";
      limits.open = false;
      describeLimits();
      targets.reset();
    }
    inviteId = undefined;
    inviteCode.value = "";
    ticketScope.textContent = "";
    issued.hidden = true;
    picker.hidden = false;
  }
  clearCode();

  const code = input("password", { spellcheck: false, required: true, placeholder: t("粘贴对方的邀请码", "Paste their invitation code") });
  code.setAttribute("aria-label", code.placeholder);
  const ip = input("text", { placeholder: t("使用邀请中的 IP", "IP from invitation") });
  const remotePort = input("number", { min: 1, max: 65535, placeholder: t("默认", "Default") });
  const candidatesList = div("pk-candidates");
  const scan = button("link", async () => {
    candidatesList.replaceChildren(hint(t("正在查找…", "Searching…")));
    await request({ op: "scan" }, ({ candidates, tailnetIp, tailnetAvailable }) => {
      candidatesList.replaceChildren(...candidates.map(item => button("pk-candidate", () => {
        ip.value = item.host;
        remotePort.value = item.port;
        address.open = true;
        code.focus();
      }, icon("local"), div("grow", el("strong", "", item.name), hint(item.host + ":" + item.port)),
      badge(item.source === "lan" ? t("局域网", "LAN") : "Tailscale"))));
      if (!candidates.length) candidatesList.append(hint(t("未发现设备。可以直接使用邀请码。", "No devices found. You can still use an invitation.")));
      if (tailnetAvailable === false && (!candidates.length || isTailnetRange(current.host))) {
        candidatesList.append(hint(t("无法读取本机 Tailscale 在线列表。可检查客户端登录状态，或直接粘贴邀请码连接。", "Tailscale device list unavailable. Check the local client or connect with an invitation.")));
      }
      if (tailnetIp) candidatesList.append(hint(t("本机 Tailscale 地址 " + tailnetIp, "Local Tailscale address {0}", tailnetIp)));
    });
    if (!candidatesList.querySelector("button") && alert.textContent) candidatesList.replaceChildren();
  }, icon("search"), t("查找设备", "Find devices"));
  const address = el("details", "pk-address", el("summary", "", t("指定对端地址", "Override address")),
    div("pk-fields", field(t("对端 IP", "Peer IP"), ip), field(t("端口", "Port"), remotePort)),
    hint(t("请核对设备与 Mesh 端口，Tailscale 候选使用默认端口。", "Verify the device and Mesh port. Tailscale suggestions use the default port.")));
  address.ontoggle = () => { if (!address.open) ip.value = remotePort.value = ""; };
  const options = div("pk-line", scan, address);
  const join = el("form", "pk-join", div("pk-inline", code, el("button", "primary", t("连接", "Connect"))),
    options, candidatesList);
  join.autocomplete = "off";
  function clearAddress() {
    ip.value = remotePort.value = "";
    address.open = false;
  }
  code.oninput = () => {
    const hub = usesHub(code.value.trim());
    if (hub) clearAddress();
    candidatesList.hidden = options.hidden = hub;
  };
  join.onsubmit = event => {
    event.preventDefault();
    const invitation = code.value.trim();
    if (invitation.startsWith("pasahub1.")) {
      code.value = "";
      toast(t("这是中心加入码，请在「注册中心」使用。节点配对需要对方生成的邀请码。", "Use that join code in Mesh hub. Pairing needs an invitation from the other node."));
      return;
    }
    const override = address.open && !usesHub(invitation);
    const known = new Set(current.peers.map(peer => peer.id));
    request({ op: "join", code: invitation, ...(override && ip.value.trim() && { host: ip.value.trim() }),
      ...(override && remotePort.value && { port: Number(remotePort.value) }) }, () => {
      code.value = "";
      code.oninput();
      clearAddress();
      candidatesList.replaceChildren();
      const added = current.peers.filter(peer => peer.capability === "worker" && active(peer) && !known.has(peer.id));
      open("node", current.peers.find(peer => !known.has(peer.id))?.nodeId);
      toast(added.length > 1 ? t("已连接 " + added.length + " 位远端 Worker，可分别请 PA 委托。", "Connected {0} remote Workers. Ask PA to delegate to any of them.", added.length)
        : t("配对完成，可以请 PA 委托对方。", "Paired. Ask PA to delegate to this node."));
    });
  };

  const receiver = div("pk-receiver", picker, issued);
  const outboundNote = note(t("粘贴对方生成的配对邀请码。查找设备只列出候选，配对后才能发起请求。", "Paste a pairing code from the other node. Finding a device gives no access."));
  const inboundNote = note("");
  const grantTab = button("", () => open("pair", null, null, "grant"), t("授予访问", "Grant access"));
  const joinTab = button("", () => open("pair", null, null, "join"), t("使用邀请码", "Use invitation"));
  const outbound = div("mx-form", outboundNote, join);
  const inbound = div("mx-form", inboundNote, receiver);
  const invitations = div("mx-invitations");
  const pairing = div("mx-form", div("mx-tabs", grantTab, joinTab), outbound, inbound, invitations);
  const tasks = div("pk-list");
  const scopeLabel = el("span", "mx-filter");
  const clearFilter = button("link", () => open("directory"), t("显示全部", "Show all"));
  const history = div("console-card pk-history", div("pk-line", title("pulse", t("协作动态", "Activity")), scopeLabel, div("grow"), clearFilter), tasks);
  const graph = createGraph(ctx, (id, side) => open(id ? "node" : "settings", id, side));
  const directory = div("mx-directory");
  const detail = div("mx-detail");
  const sectionLabel = el("h2");
  const back = button("icon-button", () => open("directory"), icon("close"));
  back.setAttribute("aria-label", t("返回节点列表", "Back to nodes"));
  const inspector = div("console-card mx-inspector", div("pk-line mx-caption", sectionLabel, back),
    directory, detail, pairing, server, hubPanelView.element);
  const stage = div("mx-stage", graph.element, inspector);

  const guide = el("details", "pk-guide", el("summary", "", t("如何连接两台电脑？", "How do I connect two computers?")),
    note(t("经注册中心连接时，两端先加入同一中心，再使用对方的配对邀请码。无需填写对端地址。", "For hub connections, join the same hub first and use a pairing invitation from the other node. No peer address is needed.")),
    note(t("在每台电脑分别选择局域网 IP 并开启 Mesh。想用「查找设备」时，两边都要开启局域网发现。", "Enable Mesh on each computer with its LAN address. Turn on LAN discovery on both to find nearby nodes.")),
    note(t("跨网络时，先安装 Tailscale，让两台电脑加入同一网络，再选择各自的 100.x 地址。「查找设备」会通过本机 Tailscale 命令行读取在线列表。", "For different networks, install Tailscale, join both computers to the same network and choose their 100.x addresses. Find devices also lists online peers via the local Tailscale CLI.")),
    note(t("接收方生成邀请码，发起方粘贴并连接。发现结果未经验证，使用前请核对来源。", "The receiving node creates an invitation. The requester pastes it to connect. Verify the source before trusting a discovered device.")));

  function connection(item, incoming) {
    const { id, nodeId, expiresAt } = item;
    const expired = isExpired(item);
    const label = nodeId ? item.name : t("等待配对", "Pending invitation");
    const title = label + " · " + capabilityLabel(item);
    const viaHub = !!item.hubId;
    const matching = viaHub && item.hubId === current.hub?.id;
    const connectionState = presence(current, item);
    const meta = [!nodeId && item.policy && permissions[mode(item)], !nodeId && replyLabel(item.policy?.reply),
      viaHub ? t("经中心", "Via hub") : t("直连", "Direct")];
    if (viaHub && !matching) meta.push(t("未连接原中心", "Original hub disconnected"));
    else if (nodeId) meta.push(statusLabels[connectionState]);
    if (!viaHub && !incoming && item.host) meta.push(item.host + ":" + item.port);
    if (incoming && item.targetId) meta.push(item.targetId);
    if (incoming && item.consultWorkers && item.policy?.consult !== "deny" && item.targetId)
      meta.push(t("咨询可只读核对", "Read-only consultations"));
    if (nodeId && item.remaining != null) meta.push(item.remaining === -1 ? unlimited :
      item.remaining === 0 ? t("次数已用完", "No requests left") : t("剩余 " + item.remaining + " 次", "{0} left", item.remaining));
    const remove = button("link danger", () => {
      if (nodeId && !expired && !confirm(incoming ?
        t("撤销「" + title + "」的授权？其他授权不受影响。", "Revoke access for {0}? Other grants stay active.", title) :
        t("断开与「" + title + "」的连接？重新连接需要新的邀请。", "Disconnect from {0}? Reconnecting requires a new invitation.", title))) return;
      request({ op: "revoke", id });
    }, incoming ? t("撤销", "Revoke") : t("断开", "Disconnect"));
    return div("pk-line pk-connection", div("grow", el("strong", "", title),
      hint(meta.filter(Boolean).join(" · ")), hint(expired ? t("已过期", "Expired") :
        item.stale ? t("成员或权限已变化，请重新配对", "Worker or access changed. Pair again.") :
        !nodeId ? t("邀请码有效至 " + date(expiresAt), "Invitation expires {0}", date(expiresAt)) :
        expiresAt ? t("有效期至 " + date(expiresAt), "Until {0}", date(expiresAt)) : ongoing)),
      current.enabled && !incoming && active(item) && (viaHub ? connectionState === "online" : connectionState !== "offline") && button("secondary", () => {
        ctx.fill("/job --worker " + item.workerId + " ");
        toast(t("请在命令后写下要交给「" + title + "」的请求。只填写愿意分享的文字。", "Add your request for {0} after the command. Include only text you want to share.", title));
      }, icon("chat"), t("请 PA 委托", "Ask PA")), remove);
  }
  function ownerReview(item) {
    const release = typeof item.proposedReply === "string";
    const decide = decision => request({ op: "decide", key: item.key, approvalId: item.approvalId, decision }, () => {
      if (release) toast(decision === "allow" ? t("已批准外发这条回复", "Reply approved for sending") : releaseLabels.rejected);
      else toast(decision === "allow" ? t("已允许本次请求", "Request approved") : t("已拒绝本次请求", "Request rejected"));
    });
    const grant = current.grants.find(link => link.id === item.grantId);
    const header = div("pk-line",
      el("strong", "", release ? t("待审核回复", "Review reply") : t("外部请求", "External request")),
      el("code", "", item.nodeId),
      item.approvalExpiresAt && hint(t("审核截止 " + date(item.approvalExpiresAt), "Review by {0}", date(item.approvalExpiresAt))),
      !release && item.capability === "worker" && grant?.workspaceWrite && badge(t("Worker 可写工作区", "Worker can write to workspace"), "warn"));
    // Render the two untrusted bodies as plain text, never Markdown. The POST
    // refers only to the server's stored proposal, never to the displayed text.
    const goal = el("pre", "", item.goal);
    const body = release ? div("mx-review",
      div("", el("strong", "", t("对方的请求", "Original request")), goal),
      div("", el("strong", "", t("拟发给「" + item.name + "」的完整回复", "Full reply to {0}", item.name)),
        el("pre", "mx-proposal", item.proposedReply))) : goal;
    const reminder = release
      ? t("请检查有无私人信息。确认后，只有上方这段回复会按原文发给对方。", "Check for private information. Only this exact reply will be released to the peer.")
      : t("仅允许处理本次请求。", "This allows work on this request only.") + " " + replyHelp[replyMode(item.replyMode ?? grant?.policy?.reply)];
    return div("mx-approval", header, body,
      div("pk-line", hint(reminder), div("grow"),
        button("secondary danger", () => decide("reject"), release ? t("不发送", "Don’t send") : t("拒绝", "Reject")),
        button("primary", () => decide("allow"), release ? t("发送这条回复", "Send this reply") : t("允许本次", "Allow once"))));
  }
  function task(item) {
    const inbound = item.direction === "in";
    // Legacy incoming IDs belonged to a separate store. Only new resident
    // receipts can safely link to this console’s job and PA history.
    const resident = inbound && item.receivedAt && (item.authorizedBy || item.status === "reviewing");
    const job = item.jobId && (inbound && !resident ? el("code", "", item.jobId) :
      link("tasks/" + encodeURIComponent(item.jobId), item.jobId));
    const status = inbound && item.releaseDecision === "rejected" && item.status === "rejected" ? badge(releaseLabels.rejected, "bad") :
      Object.hasOwn(statuses, item.status) ? badge(statuses[item.status], item.status === "rejected" ? "bad" : "warn") : ctx.status(item.status);
    const trace = el("code", "", item.traceId.slice(0, 10));
    trace.title = item.traceId;
    const downloadable = !inbound && item.status === "succeeded" && item.capability === "draft" && item.hasArtifact === true;
    const row = div("pk-line pk-task",
      el("span", "mx-kind " + (inbound ? "in" : "out"), icon("up-right"), inbound ? t("收到", "Received") : t("发出", "Sent")),
      div("grow", el("strong", "", item.name), hint([capabilityLabel(item), date(item.updatedAt),
        inbound && item.replyMode && replyLabel(item.replyMode)].filter(Boolean).join(" · "))),
      downloadable && button("link", () => request({ op: "download", key: item.key }), icon("file"), t("下载 .txt", "Download .txt")),
      job && div("row", t("本机", "Local"), job),
      item.remoteJobId && div("row", t("对端", "Peer"), el("code", "", item.remoteJobId)),
      item.permission && badge(item.permission === "readOnly" ? t("只读", "Read-only") : t("完整", "Full"), item.permission === "full" ? "warn" : "neutral"),
      item.authorizedBy && hint(accepted[item.authorizedBy]),
      inbound && item.status !== "rejected" && Object.hasOwn(releaseLabels, item.releaseDecision) && hint(releaseLabels[item.releaseDecision]), status,
      inbound && !resident ? trace : link("sessions/" + encodeURIComponent(item.traceId), icon("traces"), trace));
    if (needsOwner(item)) row.append(ownerReview(item));
    if (focusReceipt && item.key === focusReceipt) {
      focusReceipt = undefined;
      row.tabIndex = -1;
      requestAnimationFrame(() => {
        if (!row.isConnected) return;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "center" });
      });
    }
    return row;
  }

  function needsOwner(item) {
    return item.direction === "in" && item.status === "pending" && !!item.approvalId && !!item.goal;
  }
  function renderDirectory(nodes) {
    const invitationCount = current.grants.filter(item => !item.nodeId).length;
    const key = JSON.stringify([current.enabled, current.name, current.hub?.status, invitationCount,
      nodes.map(node => [node.nodeId, node.name, node.status, node.in.map(active), node.out.map(active), node.tasks.map(job => job.status)])]);
    if (directory._key === key) return;
    directory._key = key;
    const local = button("mx-local", () => open("settings"), div("pk-mark", icon("brand")),
      div("grow", el("strong", "", current.name), hint(t("本机", "This node") + " · " + current.nodeId.slice(0, 10))), icon("tune"));
    const list = div("mx-nodes");
    for (const node of nodes) {
      const { name, nodeId, status, tasks } = node;
      const running = tasks.filter(task => task.status === "running").length;
      const waiting = tasks.filter(needsOwner).length;
      const links = [node.out.some(active) && directions.out, node.in.some(active) && directions.in].filter(Boolean);
      const label = links.length === 2 ? t("双向授权", "Both directions") : links[0] ||
        (node.out.length || node.in.length ? t("授权不可用", "Access inactive") : t("未配对", "Not paired"));
      const row = button("mx-peer", () => open("node", nodeId),
        div("mx-machine", icon("local"), el("i", "mx-dot " + status)),
        div("grow", el("strong", "", name), hint([statusLabels[status], label].join(" · "))),
        waiting ? badge(t(waiting + " 待审批", "{0} pending", waiting), "warn") :
        running ? badge(t(running + " 运行中", "{0} running", running), "busy") : null, icon("arrow"));
      row.title = name + " · " + nodeId;
      list.append(row);
    }
    if (!nodes.length) list.append(note(t("还没有其他节点。双方可通过局域网、Tailscale 直连，或使用同一注册中心。", "No other nodes yet. Connect over LAN or Tailscale, or join the same hub.")));
    directory.replaceChildren(local, list);
    if (invitationCount && current.enabled) directory.append(button("link", () => open("pair"),
      t(invitationCount + " 个配对邀请", "{0} pairing invitations", invitationCount)));
    if (current.hub) directory.append(button("mx-hub-state", () => open("hub"), icon("tree"), t("注册中心", "Mesh hub"),
      div("grow"), el("i", "mx-dot " + current.hub.status), hubStatuses[current.hub.status]));
  }

  function group(items, side) {
    const incoming = side === "in";
    const first = items[0];
    const caption = div("pk-line", el("strong", "", directions[side]), div("grow"));
    const draftOnly = first.capability === "draft";
    const scoped = items.some(item => item.capability === "worker");
    const consultable = items.some(item => item.capability === "consult");
    const access = {
      ...first.policy,
      consult: draftOnly ? "allow" : consultable ? first.policy?.consult ?? "allow" : "deny",
      dispatch: scoped ? first.policy?.dispatch ?? "allow" : "deny",
      reply: replyMode(first.policy?.reply),
    };
    const summary = div("mx-summary", ...(draftOnly ? ["reply"] : Object.keys(axes)).map(key =>
      div("", hint(axes[key]), el("strong", "", (key === "reply" ? replyModes : permissions)[access[key]]))));
    const section = div("mx-relation", caption, summary);
    if (incoming && first.policy && current.enabled && current.canAccept && !isExpired(first)) {
      const edit = button("link", () => { form.hidden = !form.hidden; }, icon("tune"), t("编辑授权", "Edit access"));
      const controls = policyEditor(ctx, access);
      controls.showRequests(!draftOnly);
      controls.dispatch.disabled = !scoped;
      controls.consult.disabled = !consultable;
      const apply = button("primary", () => request({ op: "policy", id: first.id, policy: controls.value() }, () => {
        form.hidden = true;
        toast(t("此组授权已更新", "Access updated for this group"));
      }), t("保存授权", "Save access"));
      const form = div("mx-form mx-edit", controls.element,
        hint(t("修改后，受影响的请求和待审回复将失效。新增 Worker 需要重新邀请。", "Changes invalidate affected requests and pending replies. Invite again to add Workers.")), apply);
      form.hidden = true;
      caption.append(edit);
      section.append(form);
    }
    for (const item of items) section.append(connection(item, incoming));
    return section;
  }

  function renderDetail(node) {
    if (!node) { detail._key = undefined; detail.replaceChildren(); return; }
    const key = JSON.stringify([current.enabled, current.canAccept, current.hub?.id, direction, node.nodeId, node.name, node.status,
      ...[node.in, node.out].map(links => links.map(item => [item, isExpired(item), presence(current, item)]))]);
    if (detail._key === key) return;
    detail._key = key;
    const tag = el("code", "", node.nodeId);
    const overview = div("mx-selected", div("pk-line", el("i", "mx-dot " + node.status), statusLabels[node.status], tag));
    detail.replaceChildren(overview);
    if (direction) overview.append(button("link", () => open("node", node.nodeId), t("显示两个方向", "Show both directions")));
    if (!node.in.length && !node.out.length) {
      detail.append(note(t("该节点可被发现，尚未授权。让对方创建配对邀请，或授权对方请求本机。", "Discovered without access. Ask for their invitation or grant them access to this node.")),
        button("primary", () => open("pair"), t("连接节点", "Pair node")));
    }
    for (const side of direction ? [direction] : ["out", "in"]) {
      const groups = Map.groupBy(node[side], item => item.relationId || item.id);
      for (const items of groups.values()) detail.append(group(items, side));
    }
  }

  function render() {
    const { enabled, error, canAccept, workers = [] } = current;
    if (!stage.isConnected) content.replaceChildren(warning, stage, history, guide);
    const nodes = meshIndex(current);
    const node = nodes.find(other => other.nodeId === selected);
    if (panel === "node" && (!node || direction && !node[direction].length)) {
      panel = node ? "node" : "directory";
      if (!node) selected = undefined;
      direction = undefined;
    }
    if (!enabled && panel === "pair") panel = "settings";
    const waiting = current.tasks.filter(needsOwner).length;
    state.replaceChildren(enabled ? badge(t("已开启", "Enabled"), "good") : badge(t("未开启", "Off")));
    pending.hidden = !waiting;
    pending.textContent = t("待审批 " + waiting, "Pending review ({0})", waiting);
    settings.hidden = !enabled;
    pair.hidden = !enabled;
    hubButton.hidden = !enabled && !current.hub;
    warning.hidden = !error;
    if (error) warning.textContent = Object.hasOwn(messages, error) ? messages[error] : messages.unavailable;
    configure();
    approvals.update(current.approvalChannel);
    hubPanelView.update(current);
    if (hubId !== current.hub?.id) {
      hubId = current.hub?.id;
      via.value = hubId ? "hub" : "direct";
      clearAddress();
    }
    via.hidden = !hubId;
    targets.update(workers);
    choices[1].disabled = !canAccept;
    policy.consult.disabled = !canAccept;
    if (!canAccept) {
      capability.value = "policy";
      policy.consult.value = "deny";
      if (workers.length && policy.dispatch.value === "deny") policy.dispatch.value = "owner";
    }
    describeCapability();
    outboundNote.hidden = join.hidden = !enabled;
    receiver.hidden = !enabled || (!canAccept && !workers.length);
    inboundNote.textContent = receiver.hidden
      ? t("当前配置不支持接收委托。", "This configuration cannot accept requests.")
      : t("允许对方请求本机。默认长期有效，不限次数，随时可撤销。", "Let another node request help here. No expiry or quota by default. Revoke at any time.");
    if (!enabled) { code.value = ""; code.oninput(); }
    if (receiver.hidden || !current.grants.some(g => g.id === inviteId && !g.nodeId && !g.stale && g.expiresAt > Date.now() &&
        (!g.hubId || g.hubId === hubId))) clearCode();
    const tickets = current.grants.filter(item => !item.nodeId);
    const inviteKey = JSON.stringify(tickets.map(item => [item, isExpired(item)]));
    if (invitations._key !== inviteKey) {
      invitations._key = inviteKey;
      invitations.replaceChildren(...tickets.map(item => connection(item, true)));
    }
    graph.update({ self: { nodeId: current.nodeId, name: current.name, status: enabled ? "online" : "disabled" },
      nodes, selected, direction });
    sectionLabel.textContent = ({
      directory: t("节点", "Nodes"), node: node?.name, settings: t("本机设置", "Node settings"),
      hub: t("注册中心", "Mesh hub"), pair: t("连接节点", "Pair node"),
    })[panel];
    directory.hidden = panel !== "directory";
    detail.hidden = panel !== "node";
    pairing.hidden = panel !== "pair";
    server.hidden = panel !== "settings";
    hubPanelView.element.hidden = panel !== "hub";
    back.hidden = panel === "directory" || (!enabled && !nodes.length && !current.hub);
    grantTab.setAttribute("aria-pressed", String(pairingMode === "grant"));
    joinTab.setAttribute("aria-pressed", String(pairingMode === "join"));
    inbound.hidden = invitations.hidden = pairingMode !== "grant";
    outbound.hidden = pairingMode !== "join";
    renderDirectory(nodes);
    renderDetail(node);
    const list = (node ? node.tasks : current.tasks).filter(task => !direction || task.direction === direction);
    list.sort((a, b) => Number(needsOwner(b)) - Number(needsOwner(a)) || b.updatedAt - a.updatedAt);
    history.hidden = !enabled && !current.tasks.length;
    scopeLabel.textContent = [node?.name, directions[direction]].filter(Boolean).join(" · ");
    clearFilter.hidden = !node;
    const taskKey = JSON.stringify([list, node?.nodeId, list.filter(needsOwner).map(item => current.grants.find(g => g.id === item.grantId)?.workspaceWrite)]);
    if (tasks._key !== taskKey) {
      tasks._key = taskKey;
      tasks.replaceChildren(...list.map(task));
      if (!list.length) tasks.append(hint(node ? t("该节点暂无协作动态。", "No activity for this selection.") :
        t("尚无跨节点任务。配对后，点选节点，请 PA 发起委托。", "No tasks yet. Once paired, select a node and choose Ask PA.")));
    }
  }


  request();
  const timer = setInterval(() => {
    if (current?.enabled && !document.hidden && !refresh.disabled) request(undefined, undefined, true);
  }, 2500);
  return () => {
    clearInterval(timer);
    stop.abort();
    graph.dispose();
    hubPanelView.clear();
    clearCode();
    code.value = "";
    root.replaceChildren();
  };
}
