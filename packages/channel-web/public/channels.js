import { t, errorText } from "./i18n.js";
import { requestId } from "./browser-id.js";
const platforms = {
  wechat: [t("微信", "WeChat"), t("本人扫码", "Scan to connect"), "channels"],
  telegram: ["Telegram", t("机器人私聊", "Direct messages"), "worker"],
  feishu: [t("飞书", "Feishu"), t("HTTPS 推送", "HTTPS events"), "stellar"],
  lark: ["Lark", t("HTTPS 推送", "HTTPS events"), "goals"],
};
const statuses = { connecting: [t("连接中", "Connecting"), "warn"], listening: [t("监听中", "Listening"), "good"], error: [t("连接异常", "Connection error"), "bad"] };
const blank = channel => ({
  channel, accountId: "", ownerId: "", tenantId: "", conversationId: "", port: 0,
  tokenEnv: "", appSecretEnv: "", verificationTokenEnv: "", encryptKeyEnv: "",
});
export const channels = { web: "Web", ...Object.fromEntries(Object.entries(platforms).map(([id, [name]]) => [id, name])) };
function links(settings) {
  const primary = !settings?.im || settings.im.channel === "none" ? [] : [{ id: "primary", im: settings.im, isolated: false }];
  return [...primary, ...(settings?.connections ?? [])];
}
const peer = c => c.label?.trim() || c.im.ownerId || c.im.accountId || t("新连接", "New connection");
const title = c => (channels[c.im.channel] ?? c.im.channel) + " · " + peer(c);

function peerNames(items) {
  const names = new Map();
  for (const link of items) {
    const duplicate = items.some(other => other !== link && title(other) === title(link));
    names.set(link.id, peer(link) + (duplicate ? " · " + link.im.accountId : ""));
  }
  return names;
}
export const channelPeers = settings => peerNames(links(settings));

export function channelDestinations(settings) {
  const shared = links(settings).filter(c => !c.isolated);
  const labels = new Map([["web", t("本机 Web", "Local Web")]]);
  const peers = peerNames(shared);
  for (const link of shared) {
    labels.set(link.id, (channels[link.im.channel] ?? link.im.channel) + " · " + peers.get(link.id));
  }
  const auto = shared.length === 1 ? shared[0].id : "web";
  const target = !settings?.notifyId || settings.notifyId === "auto" ? auto : settings.notifyId;
  return { labels, defaultLabel: labels.get(target) ?? labels.get("web") };
}

const statusOf = (data, id) => data.imStatuses?.[id] ?? (id === "primary" ? data.imStatus : undefined);
export function channelSummary(data, active) {
  const items = links(active);
  if (!items.length) {
    const tone = data.imStatus || "disabled";
    return { text: statuses[tone] ? "IM " + statuses[tone][0] : t("IM 未配置", "No IM"), tone, title: t("设置消息渠道", "Channel settings") };
  }
  const states = items.map(c => statusOf(data, c.id));
  const count = states.filter(s => s === "listening").length;
  const tone = states.includes("error") ? "error" : count === items.length ? "listening" : "connecting";
  const text = items.length === 1 ? channels[items[0].im.channel] + " " + statuses[tone][0] : "IM " + count + "/" + items.length + t(" 监听中", " listening");
  return { tone, text, title: items.map((c, i) => title(c) + " · " + (statuses[states[i]]?.[0] || t("未连接", "Offline"))).join("\n") };
}

function drawCode(pixels) {
  const canvas = document.createElement("canvas");
  const size = pixels.length;
  const scale = Math.ceil(360 / (size + 8));
  canvas.width = canvas.height = (size + 8) * scale;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", t("本人微信扫码连接", "Scan with your WeChat account"));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (pixels[y][x] === "1") ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
  }
  return canvas;
}

// A scan belongs to one editor. Never assign a late reply to another connection.
function wechatEditor(ui, im, changed) {
  const { div, el, button, postSettings, hint, rebind } = ui;
  const area = div("im-bind");
  const message = el("strong");
  message.setAttribute("aria-live", "polite");
  const controls = div("im-bind-controls");
  const picture = div("im-qr");
  area.append(picture, div("im-scan-info", message,
    hint(t("请用自己的微信扫码并在手机上确认。凭据保存在本机，无需公网地址。", "Scan with WeChat and confirm on your phone. Credentials stay on the Pasa host. No public address is needed.")), controls));
  let session;
  function idle(text) {
    picture.replaceChildren();
    message.textContent = text || (im.ownerId ? t("已绑定 · ", "Linked · ") + im.ownerId : t("连接个人微信", "Connect WeChat"));
    controls.replaceChildren(button("secondary", start, im.accountId ? t("重新扫码", "Scan again") : t("生成二维码", "Get QR code")));
  }
  function stop() {
    const old = session;
    if (!old) return;
    session = undefined;
    clearTimeout(old.timer);
    old.observer.disconnect();
    window.removeEventListener("hashchange", stop);
    window.removeEventListener("pagehide", stop);
    if (old.id) postSettings("/api/wechat", { action: "cancel", id: old.id }).catch(() => {});
    idle();
  }
  function start() {
    stop();
    const observer = new MutationObserver(() => { if (!area.isConnected) stop(); });
    observer.observe(area.closest("form").parentElement, { childList: true, subtree: true });
    session = { observer };
    window.addEventListener("hashchange", stop);
    window.addEventListener("pagehide", stop);
    message.textContent = t("正在生成二维码…", "Generating QR code…");
    controls.replaceChildren(button("link", stop, t("取消扫码", "Cancel scan")));
    void request(session, { action: "start" });
  }
  function askPin(scan, retry) {
    message.textContent = retry ? t("验证码未通过，请重新输入", "Incorrect code. Please try again.") : t("请输入微信显示的数字验证码", "Enter the code shown in WeChat");
    const pin = el("input");
    pin.setAttribute("aria-label", t("微信验证码", "WeChat verification code"));
    pin.inputMode = "numeric";
    pin.autocomplete = "one-time-code";
    pin.maxLength = 16;
    const submit = button("secondary", () => {
      const digits = pin.value.trim();
      if (!/^\d+$/.test(digits)) { message.textContent = t("验证码只能包含数字", "Use digits only."); pin.focus(); return; }
      pin.value = "";
      message.textContent = t("正在验证…", "Verifying…");
      controls.replaceChildren(button("link", stop, t("取消扫码", "Cancel scan")));
      void request(scan, { action: "poll", id: scan.id, pin: digits });
    }, t("验证", "Verify"));
    pin.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); submit.click(); } };
    controls.replaceChildren(pin, submit, button("link", stop, t("取消扫码", "Cancel scan")));
    pin.focus();
  }
  async function request(scan, args) {
    if (session !== scan) return;
    try {
      const reply = await postSettings("/api/wechat", args);
      if (session !== scan) {
        if (args.action === "start") postSettings("/api/wechat", { action: "cancel", id: reply.id }).catch(() => {});
        return;
      }
      scan.id = reply.id;
      if (reply.status === "confirmed") {
        const same = im.accountId === reply.accountId && im.ownerId === reply.ownerId;
        im.accountId = reply.accountId;
        im.ownerId = reply.ownerId;
        scan.id = undefined;
        stop();
        changed();
        idle(same ? t("已重新授权，请重载服务。", "WeChat access restored. Reload Pasa to apply.") : t("扫码成功，请保存设置并重载。", "WeChat connected. Save settings and reload Pasa."));
        if (same) rebind();
        return;
      }
      if (reply.status === "pin") return askPin(scan, !!args.pin);
      if (reply.status === "qr") {
        message.textContent = picture.childElementCount ? t("二维码已更新，请重新扫码", "QR code refreshed. Scan again.") : t("等待微信扫码", "Waiting for WeChat scan");
        picture.replaceChildren(drawCode(reply.pixels));
        area.scrollIntoView({ block: "nearest" });
      } else if (reply.status === "scanned") {
        message.textContent = t("已扫码，请在手机上确认", "Scanned. Confirm on your phone.");
      } else if (reply.status !== "waiting") {
        stop();
        return idle(t("二维码已失效，请重新扫码。", "QR code expired. Please scan again."));
      }
      scan.timer = setTimeout(() => request(scan, { action: "poll", id: scan.id }), 1000);
    } catch (error) {
      if (session !== scan) return;
      stop();
      idle(error.message ? errorText(error.message) : t("连接失败，请重新扫码。", "Connection failed. Please scan again."));
    }
  }
  area.cancel = stop;
  idle();
  return area;
}

function platformEditor(ui, im, changed) {
  const { div, el, field, hint, settingsNote } = ui;
  if (im.channel === "wechat") return wechatEditor(ui, im, changed);
  const telegram = im.channel === "telegram";
  const prefix = im.channel.toUpperCase();
  const account = (key, title, placeholder, pattern = "\\S+") => field(im, key, title, { required: true, placeholder, pattern });
  const env = (key, title, name) => field(im, key, title, {
    placeholder: name, pattern: "[A-Za-z_][A-Za-z0-9_]*", info: t("留空使用 ", "Leave blank to use ") + name,
  });
  const fields = telegram ? [
    account("accountId", t("机器人 ID", "Bot ID"), t("机器人的数字 ID", "Numeric bot ID"), "[1-9][0-9]*"),
    account("ownerId", t("用户 ID", "User ID"), t("私聊用户的数字 ID", "Numeric ID of the person messaging the bot"), "[1-9][0-9]*"),
    env("tokenEnv", t("Bot Token 变量名", "Bot token variable"), "TELEGRAM_BOT_TOKEN"),
  ] : [
    account("accountId", t("应用 ID", "App ID"), "App ID"), account("tenantId", t("租户标识", "Tenant key"), "tenant_key"),
    account("ownerId", t("用户 open_id", "User open_id"), "ou_…", "ou_\\S+"), account("conversationId", t("私聊 chat_id", "Direct message chat_id"), "oc_…", "oc_\\S+"),
    env("appSecretEnv", t("App Secret 变量名", "App secret variable"), prefix + "_APP_SECRET"),
    env("verificationTokenEnv", t("Verification Token 变量名", "Verification token variable"), prefix + "_VERIFICATION_TOKEN"),
    env("encryptKeyEnv", t("Encrypt Key 变量名", "Encryption key variable"), prefix + "_ENCRYPT_KEY"),
    field(im, "port", t("本机回调端口", "Local callback port"), { min: 0, max: 65535, info: t("0 使用默认端口，同机多条连接须使用不同端口", "Use 0 for the default. Each connection on this host needs a different port.") }),
  ];
  const body = div("im-fields", hint(t("只填环境变量名，勿粘贴密钥。请在启动 Pasa 的环境中配置实际值。", "Enter only variable names here. Set the secret values in the environment that starts Pasa.")), div("form-grid", fields));
  if (telegram) {
    body.append(settingsNote(t("Pasa 主动向 Telegram 收取消息，无需公网地址。每条连接使用独立机器人，请勿与其他轮询程序或 Webhook 共用。", "Pasa polls Telegram directly. No public address is needed. Give each connection a dedicated bot and keep it separate from other pollers or webhooks.")));
  } else {
    const endpoint = el("code");
    const update = () => { endpoint.textContent = "http://127.0.0.1:" + (im.port || (im.channel === "feishu" ? 8787 : 8788)) + "/" + im.channel; };
    fields.at(-1).querySelector("input").addEventListener("input", update);
    update();
    body.append(settingsNote(
      [t("让平台把消息推送到你的公网 HTTPS 地址。反向代理仅将 ", "Point the platform’s events to a public HTTPS URL. Configure your reverse proxy to forward only "), el("code", "", "POST /" + im.channel), t(" 转到 ", " to "), endpoint, t("，保留请求体和 X-Lark 请求头，勿公开控制台。", ". Preserve the request body and X-Lark headers. Keep the console private.")],
      [t("启用机器人和加密推送，订阅 ", "Enable the bot and encrypted events, then subscribe to "), el("code", "", "im.message.receive_v1"), t("。保存并重载后，在平台验证回调地址。", ". Save and reload Pasa before verifying the callback URL on the platform.")]));
  }
  return body;
}

export function channelEditor(ui) {
  const { edits, current, data, el, div, button, badge, icon, field, heading, hint, updateFooter, link, toast } = ui;
  const mark = channel => div("im-mark im-" + channel, icon(platforms[channel]?.[2] || "local"));
  const providers = div("im-platforms");
  const list = div("im-list");
  const editor = div("im-editor");
  const notify = el("select");
  notify.name = "notifyId";
  notify.setAttribute("aria-label", t("主动通知发送到", "Send notifications to"));
  notify.onchange = () => { edits.notifyId = notify.value; updateFooter(); };
  const root = div("im-connections",
    providers, editor,
    div("sheet im-card", div("im-card-title", el("h2", "", t("消息连接", "Connections")), hint(t("默认回复原来的对话。", "Replies go back to the original chat by default."))), list),
    div("sheet im-notify", div("grow", el("h2", "", t("主动通知发送到", "Send notifications to")),
      hint(t("自动选择时，只有一条共享连接就发到那里，否则只发到本机 Web。独立上下文不接收共享提醒。", "Auto uses the only shared connection when there is one. Otherwise, notifications stay in local Web. Isolated chats never receive shared notifications."))), notify));
  let selected, last = data;
  const active = links(current.active), saved = links(current.settings);
  const matches = (items, c) => items.some(a => a.id === c.id && a.label === c.label && a.isolated === c.isolated
    && JSON.stringify(a.im) === JSON.stringify(c.im));
  function state(c) {
    if (!matches(saved, c)) return badge(t("未保存", "Unsaved"), "busy");
    if (!matches(active, c)) return badge(t("待重载", "Reload needed"), "warn");
    const status = statusOf(last, c.id);
    return badge(...(statuses[status] || [t("未连接", "Offline")]));
  }
  function forgetTarget(id) {
    if (edits.notifyId !== id) return;
    edits.notifyId = "web";
    toast(t("主动通知已改回本机 Web，保存后生效。", "Notifications will go to local Web when you save."));
  }
  function remove(c) {
    if (c.id === "primary") edits.im = blank("none");
    else edits.connections = edits.connections.filter(item => item.id !== c.id);
    forgetTarget(c.id);
    if (selected?.id === c.id) { selected = undefined; show(); }
    else refresh();
  }
  function refresh() {
    const connections = links(edits);
    const rows = connections.map(c => {
      const edit = button("link", () => show(c), t("编辑", "Edit"));
      edit.setAttribute("aria-label", t("编辑 ", "Edit ") + title(c));
      const del = button("link danger", () => remove(c), t("移除", "Remove"));
      del.setAttribute("aria-label", t("移除 ", "Remove ") + title(c));
      const label = c.label?.trim();
      const labelText = label ? label + " · " + platforms[c.im.channel][0] : platforms[c.im.channel][0];
      const detail = hint(c.im.ownerId + " · " + c.im.accountId);
      detail.title = detail.textContent;
      return div("im-row" + (c.id === selected?.id ? " im-current" : ""), mark(c.im.channel),
        div("im-name", el("strong", "", labelText), detail),
        el("span", "im-scope", c.isolated ? t("独立上下文", "Isolated") : t("共享上下文", "Shared")), state(c),
        div("im-actions", edit, del));
    });
    list.replaceChildren(div("im-row", mark("web"),
      div("im-name", el("strong", "", t("本机 Web", "Local Web")), hint(t("仅这台电脑可访问", "Only accessible on this host"))),
      el("span", "im-scope", t("共享上下文", "Shared")), badge(t("默认入口", "Default")), div("im-actions", link("pa", t("打开对话", "Open chat")))), ...rows);
    const { labels, defaultLabel } = channelDestinations({ ...edits, notifyId: "auto" });
    notify.replaceChildren(new Option(t("自动 · ", "Auto · ") + defaultLabel, "auto"),
      ...Array.from(labels, ([id, name]) => new Option(name, id)));
    notify.value = edits.notifyId ?? "auto";
    for (const b of providers.children) b.setAttribute("aria-pressed", String(b.dataset.platform === selected?.im.channel));
    updateFooter();
  }
  root.updateStatus = next => {
    if (JSON.stringify([last.imStatuses, last.imStatus]) === JSON.stringify([next.imStatuses, next.imStatus])) return;
    last = next;
    refresh();
  };
  function show(c) {
    if (selected && links(edits).some(item => item.id === selected.id)) {
      const invalid = editor.querySelector(":invalid");
      if (invalid) { invalid.reportValidity(); return; }
    }
    editor.querySelector(".im-bind")?.cancel();
    editor.replaceChildren();
    selected = c;
    if (!c) return refresh();
    const primary = c.id === "primary";
    const existing = links(edits).some(item => item.id === c.id);
    const name = platforms[c.im.channel][0];
    function changed() {
      // An unfinished scan or account form is local UI state, never a saved connection.
      if (!primary && !edits.connections.includes(c) && c.im.accountId && c.im.ownerId
          && !editor.querySelector(":invalid")) edits.connections.push(c);
      refresh();
    }
    const actions = div("im-card-title", mark(c.im.channel),
      el("h2", "grow", (existing ? t("编辑 ", "Edit ") : t("添加 ", "Add ")) + name),
      button("link", () => show(), t("收起", "Collapse"), icon("close")));
    const form = div("sheet im-form", actions);
    if (!primary) {
      const label = field(c, "label", t("备注名", "Display name"), { placeholder: t("可选，如小雨，用于标识消息来源", "Optional label for the sender, e.g. Alex") });
      label.querySelector("input").maxLength = 60;
      const scope = el("input");
      scope.type = "checkbox";
      scope.name = "isolated";
      scope.checked = c.isolated;
      const note = hint("");
      const describe = () => { note.textContent = c.isolated ? t("使用自己的会话和记忆，后台仍可查看消息。", "Keep a separate session and memory. Messages remain visible in the console.") : t("与 Web 和其他共享连接使用同一 PA 会话和记忆。", "Use the same PA session and memory as Web and other shared chats."); };
      describe();
      scope.oninput = () => {
        c.isolated = scope.checked;
        if (scope.checked) forgetTarget(c.id);
        describe();
      };
      form.append(div("form-grid im-identity", label,
        el("label", "preference", div("grow", el("strong", "", t("独立上下文", "Isolated")), note), scope)));
    } else {
      form.append(hint(t("这条原有连接与本机 Web 共享会话和记忆。更换或移除绑定会切换数据空间，并暂停定时任务和心跳。", "This legacy connection shares the local Web session and memory. Changing or removing it switches data stores and pauses scheduled tasks and heartbeats.")));
    }
    form.append(platformEditor(ui, c.im, changed));
    form.oninput = changed;
    editor.append(form);
    refresh();
    form.scrollIntoView({ block: "nearest" });
  }
  for (const [key, [name, note]] of Object.entries(platforms)) {
    const add = button("im-platform", () => {
      const im = blank(key);
      if (key === "lark" || key === "feishu") {
        const ports = links(edits).filter(c => ["feishu", "lark"].includes(c.im.channel))
          .map(c => c.im.port || (c.im.channel === "feishu" ? 8787 : 8788));
        let port = key === "feishu" ? 8787 : 8788;
        if (ports.includes(port)) {
          while (ports.includes(port)) port++;
          im.port = port;
        }
      }
      show({ id: "im-" + requestId().slice(0, 8), im, label: "", isolated: false });
    }, mark(key), div("im-name grow", el("strong", "", name), hint(note)), icon("add"));
    add.setAttribute("aria-label", t("添加 ", "Add ") + name);
    add.dataset.platform = key;
    providers.append(add);
  }
  refresh();
  return [heading(t("可以连接多个私聊。同一平台可添加多个机器人，每条连接绑定一位用户。", "Connect multiple direct chats, even on the same platform. Each connection pairs one bot with one person."), link("pa", t("查看对话", "View chat"), icon("arrow"))), root];
}
