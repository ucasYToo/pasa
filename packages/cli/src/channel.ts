import { webhookKey } from "@pasa/channel-webhook";
import type { webhookHost } from "./webhooks.js";
import { createHash, randomUUID } from "node:crypto";
import { webConsoleKey, type Admin, type WebMessage } from "@pasa/channel-web";
import { localHooksKey } from "@pasa/observer-hooks";
import { assistantKey, delegation, ShadowInbox, type AssistantReply } from "@pasa/core";
import type { Kernel } from "@pasa/kernel";
import { packKey } from "@pasa/pack";
import { MeshApprovals } from "./mesh-approvals.js";
import {
  traceStoreKey, RuntimeBusyError, debugStoreKey, channelAdapterKey, conversationStoreKey, jobExecutorKey, jobStoreKey, checkStoreKey,
  type ConversationStore, type ChannelAdapter, type ChannelAddress, type ChannelInstance, type ChannelMessage, type ChannelReply,
} from "@pasa/types";
import { Updates } from "./updates.js";
import { management } from "./management.js";
import { reviewSettings, startClock } from "./clock.js";
import type { Preferences } from "./settings.js";
import { command, format } from "./commands.js";
import { announceStartup, bindOwner, findingText, memoryFiles, shadowTraceKey, snapshot, startHost } from "./host.js";

function same(a: ChannelInstance, b: ChannelInstance) {
  return a.channelId === b.channelId && a.accountId === b.accountId && a.tenantId === b.tenantId;
}

type Response = ChannelReply & Pick<WebMessage, "jobIds" | "kind" | "quiet"> & { recipients?: readonly string[] };
type SendOptions = { failed?: boolean; id?: string; durationMs?: number; jobId?: string };
const channelName = { web: "Web", wechat: "微信", feishu: "飞书", lark: "Lark", telegram: "Telegram" };

interface Endpoint {
  channel: WebMessage["channel"];
  adapter: ChannelAdapter;
  address: ChannelAddress;
  ownerId: string;
  owner: string;
  linkId: string;
  peer: string;
}

interface Connection {
  id: string;
  config?: unknown;
  adapter?: ChannelAdapter;
  linkId?: string;
  label?: string;
}

type Destination = Pick<Endpoint, "channel" | "owner" | "linkId">;
type Route = { origin?: Destination; replyTo?: string; targets: Destination[] };
type Status = "connecting" | "listening" | "error";

export interface ConsoleHistory {
  previous?: { scope: string; messages: Map<string, WebMessage>; inbox: ReturnType<ShadowInbox["snapshot"]> };
}

interface Routing {
  hooks?: ReturnType<typeof webhookHost>;
  history?: ConsoleHistory;
  headless?: boolean;
  extraChannels?: readonly Connection[];
  notifyId?: string;
  mirrorStatuses?: () => Record<string, string>;
  mirror?: {
    adapter?: ChannelAdapter;
    incoming?: ConversationStore;
    linkId: string;
    label: string;
    record(message: WebMessage): void;
    status(value: Status): void;
  };
}

function destination({ channel, owner, linkId }: Endpoint): Destination {
  return { channel, owner, linkId };
}

function endpoint(kernel: Kernel, channel: string, options?: unknown, link?: Omit<Connection, "id">): Endpoint {
  if (channel !== "web" && channel !== "telegram" && channel !== "feishu" && channel !== "lark" && channel !== "wechat") {
    throw new Error("未知渠道");
  }
  const adapter = link?.adapter ?? kernel.get(channelAdapterKey(channel));
  const instance = adapter.instance;
  const web = channel === "web";
  const config = options as { ownerId?: string; conversationId?: string; accountId?: string; tenantId?: string } | undefined;
  if (instance.channelId !== channel || (config?.accountId && config.accountId !== instance.accountId)
      || (config?.tenantId && config.tenantId !== instance.tenantId)) throw new Error("连接与渠道账号不匹配");
  const ownerId = web ? "local" : config?.ownerId;
  const conversationId = web ? "local" : config?.conversationId ?? ownerId;
  if (!conversationId || !ownerId) throw new Error("Missing channel owner");
  const address = { ...instance, conversationId };
  const owner = web ? "local" : JSON.stringify([channel, instance.accountId, instance.tenantId, ownerId, conversationId]);
  const linkId = web ? "web" : link ? link.linkId ?? channel : "primary";
  const peer = web ? "本机" : link?.label?.trim() || ownerId;
  return { channel, adapter, address, ownerId, owner, linkId, peer };
}

// Only the in-memory view namespaces IM IDs. Native replies use the provider's original ID.
function viewId(source: Endpoint, id: string) {
  const prefix = source.linkId === "primary" ? source.channel : source.linkId;
  return source.channel === "web" ? id : prefix + ":" + id;
}

function sender({ channel, linkId, peer }: Endpoint) {
  return { channel, linkId, peer };
}

export async function runChannel(
  kernel: Kernel, plugins: readonly string[], channel: string, options: unknown, signal: AbortSignal,
  admin?: Admin, onListen?: (url: string) => void, prefs?: Preferences, initial = true,
  { extraChannels = [], notifyId, mirror, mirrorStatuses, headless, history, hooks }: Routing = {},
) {
  const primary = endpoint(kernel, channel, options, mirror);
  const web = kernel.has(webConsoleKey) ? kernel.get(webConsoleKey) : undefined;
  const observation = kernel.has(localHooksKey) ? kernel.get(localHooksKey) : undefined;
  const channels = new Map([[primary.owner, primary]]);
  const imStatuses = new Map<string, Status>();
  function status(source: Endpoint, value: Status) {
    if (source.channel === "web") return;
    imStatuses.set(source.linkId, value);
    mirror?.status(value);
    web?.refresh();
  }
  function record(message: WebMessage) {
    web?.record(message);
    if (mirror) {
      // The parent console has a different trace and job store.
      const { traceId, jobIds, suggestedReplies, ...row } = message;
      mirror.record(row);
    }
  }
  status(primary, "connecting");
  if (web && channel !== "web") channels.set("local", endpoint(kernel, "web"));
  for (const link of extraChannels) {
    if (link.id === "channel-web") continue;
    const source = endpoint(kernel, link.id.slice("channel-".length), link.config, link);
    if (channels.has(source.owner)) continue;
    if (["primary", "web", channel].includes(source.linkId) || imStatuses.has(source.linkId)) {
      throw new Error("渠道连接 ID 重复");
    }
    channels.set(source.owner, source);
    status(source, "connecting");
  }
  const byLink = new Map([...channels.values()].map(source => [source.linkId, source]));
  const notify = !notifyId || mirror ? primary : byLink.get(notifyId) ?? channels.get("local");
  bindOwner(kernel, primary.owner);
  const routes = kernel.get(conversationStoreKey);
  // Transport deduplication follows the account across changes of context.
  const receipts = mirror?.incoming ?? routes;
  const approvals = !mirror && kernel.has(packKey) ? new MeshApprovals(kernel.get(packKey), routes,
    [...channels.values()].filter(s => s.channel !== "web" && s.adapter.capabilities.privateOwner).map(s => ({
      owner: s.owner, linkId: s.linkId, label: [channelName[s.channel], ...(s.peer !== s.ownerId ? [s.peer] : []),
        s.ownerId, s.address.accountId].join(" · "),
      listening: () => imStatuses.get(s.linkId) === "listening",
      send: message => s.adapter.send(s.address, message),
    }))) : undefined;
  if (approvals) signal.addEventListener("abort", () => approvals.close(), { once: true });
  const webhooks = web && hooks && !mirror && !headless ? kernel.get(webhookKey) : undefined;
  if (webhooks) hooks!.connect([...byLink.values()].map(s => ({
    id: s.linkId, name: channelName[s.channel] + " · " + s.peer, owner: s.owner,
  })), kernel.get(jobExecutorKey), () => web?.refresh());
  const assistant = kernel.get(assistantKey);
  const scope = JSON.stringify([prefs?.file, primary.owner]);
  const prior = !mirror && history?.previous?.scope === scope ? history.previous : undefined;
  const inbox = new ShadowInbox(() => web?.refresh(), prior?.inbox);
  const admitted = new Map<string, string>();
  const incomingKey = (owner: string, id: string) =>
    "in:" + createHash("sha256").update(JSON.stringify([owner, id])).digest("hex");
  let foreground = 0;

  // Aliases can be reused. Only the original account and peer may receive a replay.
  function remember(traceId: string, source: Endpoint, replyTo?: string) {
    const origin = destination(source);
    routes.set("endpoint:" + traceId, JSON.stringify({ origin, replyTo, targets: [origin] }));
  }
  function route(traceId: string): Route | undefined {
    const stored = routes.get("endpoint:" + traceId);
    if (stored) return JSON.parse(stored) as Route;
    const replyTo = routes.get("route:" + traceId);
    if (!replyTo) return;
    const origin: Destination = routes.get("web:" + traceId)
      ? { channel: "web", owner: "local", linkId: "web" } : destination(primary);
    return { origin, replyTo, targets: [origin] };
  }

  function resolveRoute(traceId: string, recipients?: readonly string[]): Route {
    const saved = route(traceId);
    if (saved && (mirror || !recipients?.length)) return saved;
    const ids = !mirror && recipients?.length ? recipients : [notify?.linkId ?? "web"];
    const targets = [...new Set(ids)].map((linkId): Destination => {
      const source = byLink.get(linkId);
      // An unavailable explicit selection must never fall back to a different account.
      return source ? destination(source) : { channel: "web", owner: "", linkId };
    });
    const selected = { ...saved, targets };
    routes.set("endpoint:" + traceId, JSON.stringify(selected));
    return selected;
  }

  async function send({ recipients, ...reply }: Response,
    { failed = false, id = "out:" + randomUUID(), durationMs, jobId }: SendOptions = {}) {
    const traceId = reply.traceId ?? id;
    const { origin, targets, replyTo } = resolveRoute(traceId, recipients);
    inbox.receive(reply.role ?? "pa", traceId, reply.text);
    // An undelivered job is replayed as a whole. Acknowledge each successful destination separately.
    const receipt = jobId && "delivered:" + jobId;
    const done = new Set<string>(receipt ? JSON.parse(routes.get(receipt) ?? "[]") : []);
    const outcomes = await Promise.allSettled(targets.map(async (saved, i) => {
      if (done.has(saved.owner)) return;
      const target = channels.get(saved.owner);
      const rowId = i ? id + ":" + i : id;
      if (!target) {
        record({ ...reply, id: rowId, role: "pa", channel: saved.channel, linkId: saved.linkId,
          at: Date.now(), peer: "未连接 · " + saved.linkId, status: reply.quiet ? "sent" : "failed" });
        if (!reply.quiet) throw new Error("原消息渠道未连接");
        return;
      }
      await deliver(target, reply, failed, rowId, durationMs, saved.owner === origin?.owner ? replyTo : undefined);
      if (receipt) {
        done.add(saved.owner);
        routes.set(receipt, JSON.stringify([...done]));
      }
    }));
    if (outcomes.some(result => result.status === "rejected")) throw new Error("部分消息未交付");
  }

  async function deliver(target: Endpoint, reply: Response, failed: boolean, id: string, durationMs?: number, replyTo?: string) {
    const { jobIds, kind, quiet, ...message } = reply;
    const outgoing = {
      ...message,
      ...(jobIds?.length && { text: message.text + "\n任务 " + jobIds.join("、") }),
      ...(replyTo && target.adapter.capabilities.replyTo && { replyTo }),
    };
    const row: WebMessage & ChannelReply = {
      ...sender(target), ...reply, id, at: Date.now(), role: reply.role ?? "pa", status: failed ? "failed" : "sent",
      ...(replyTo && { replyTo: viewId(target, replyTo) }), ...(durationMs !== undefined && { durationMs }),
    };
    if (quiet) return record(row);
    if (target.channel === "web") return target.adapter.send(target.address, row);
    record({ ...row, status: "pending" });
    try {
      await target.adapter.send(target.address, outgoing);
      record(row);
    } catch {
      record({ ...row, status: "failed" });
      throw new Error("IM 消息未交付");
    }
  }

  function replyBody(reply: AssistantReply): Response {
    return {
      role: "pa", text: format(reply, true), ...(reply.quiet && { quiet: true }),
      ...(reply.recipients?.length && { recipients: reply.recipients }),
      ...(reply.jobs.length && { kind: "dispatch" as const, jobIds: reply.jobs.map(job => job.id) }),
      ...(reply.suggestedReplies && { suggestedReplies: reply.suggestedReplies }),
    };
  }
  const announce = (traceId: string, reply: AssistantReply, kind: "startup" | "schedule" | "reminder") =>
    send({ ...replyBody(reply), traceId, kind }, { failed: !!reply.dispatchError });
  const greet = (source?: Endpoint, replyTo?: string) => announceStartup(kernel, signal,
    (text, traceId, durationMs, quiet, recipients?: readonly string[]) => {
      if (source) remember(traceId, source, replyTo);
      return send({ traceId, text, role: "pa", kind: "startup", quiet, ...(recipients && { recipients }) }, { durationMs });
    }, source && "new");

  const updates = !mirror ? new Updates(routes, signal) : undefined;
  const messages = prior?.messages ?? new Map<string, WebMessage>();
  function busy() {
    return foreground || admitted.size || assistant.memoryReviewStatus()?.status === "running" || assistant.status().startedAt || assistant.shadowStatus().startedAt
      || assistant.shadowStatus().queued || kernel.get(jobStoreKey).list().some(j => ["queued", "running"].includes(j.status))
      || kernel.get(checkStoreKey).list().some(c => c.status === "pending");
  }
  function reload() {
    if (!admin || signal.aborted) return;
    if (updates?.snapshot().busy) throw new Error("正在更新，请完成后重载。");
    if (updates?.snapshot().installed) throw new Error("新版本已安装，请重新启动进程使其生效。");
    if (busy()) throw new Error("仍有对话、任务或核实在进行，请等待结束后应用。");
    admin.apply();
    if (history) history.previous = { scope, messages, inbox: inbox.snapshot() };
  }
  // Deliver the receipt first. If somebody edits the profile before the host
  // becomes idle, that newer draft must go through its own apply decision.
  function whenIdle(revision: number) {
    const check = () => {
      if (signal.aborted || prefs?.revision !== revision || !prefs.read().pending) return;
      if (busy() || updates?.snapshot().busy) return void setTimeout(check, 500).unref();
      try { reload(); }
      catch { console.warn("配置已保存，服务未重载。请在设置中检查待应用项。"); }
    };
    setTimeout(check, 300).unref();
  }
  const userTurns = new Set<string>();
  const manage = prefs && management(kernel, prefs, plugins, updates && { updates, announce }, {
    fromUser: traceId => userTurns.has(traceId),
    ...(admin && { reload: whenIdle }),
    ...(admin?.autostart && { autostart: admin.autostart }),
    ...(kernel.has(debugStoreKey) && { debug(enabled) {
      debug?.setEnabled(enabled);
      return debug?.enabled === true;
    } }),
  });
  const debug = startHost(kernel, {
    inbox, announce, bindRoute: resolveRoute,
    ...(prefs?.active.dailyMemory && reviewSettings(prefs)),
    recipients: !mirror && byLink.size > 1
      ? [...byLink.values()].map(s => ({ id: s.linkId, name: channelName[s.channel] + "·" + s.peer })) : [],
    ...(manage && { manage }),
    send: (job, retry) => send({
      ...(job.report?.quiet && { quiet: true }), traceId: job.traceId, role: "pa", jobIds: [retry?.id ?? job.id], kind: retry ? "retry" : "report",
      text: job.report?.text ?? "这次我还没能核对出结果，记录保存在任务详情里。",
    }, { jobId: job.id }),
    followUp: (request, reply) => send({ ...replyBody(reply), traceId: request.traceId }, { failed: !!reply.dispatchError }),
    onError: () => console.warn("后台交付失败，请检查渠道与运行状态。"),
  }, (finding) => send({ role: "pa", traceId: finding.traceId, text: findingText(finding) }));

  if (web && !headless) {
    const url = await web.start(() => {
      const state = snapshot(kernel, plugins, prefs?.active.dailyMemory?.time);
      // A saved route survives restarts. Jobs without one (e.g. from the CLI) have no known channel.
      const jobs = state.jobs.map(job => {
        const saved = route(job.traceId);
        const source = saved?.origin ?? saved?.targets[0];
        return source ? { ...job, channel: source.channel, linkId: source.linkId } : job;
      });
      const statuses = { ...Object.fromEntries(imStatuses), ...mirrorStatuses?.() };
      const imStatus = imStatuses.values().next().value ?? Object.values(statuses)[0] ?? "disabled";
      return { ...state, ...inbox.snapshot(), jobs, memoryReview: assistant.memoryReviewStatus(), updates: updates?.snapshot(), imStatuses: statuses, imStatus,
        observation: observation?.snapshot(),
        settingsRevision: prefs?.revision, bootstrap: manage?.onboarding(),
        bootstrapStep: manage?.bootstrapStep(), bootstrapWorkerId: manage?.bootstrapWorkerId(), bootstrapGreeting: manage?.greeting() };
    }, admin && {
      ...admin,
      ...(webhooks && { webhooks }),
      ...(approvals && admin.pack && { pack: approvals.console(admin.pack) }),
      ...(observation && { observation }),
      workerDirectory(text, requested) {
        const route = delegation(text, requested)?.route;
        if (!route?.workerId) throw new Error("请在 Worker 新会话中选择工作目录。");
        const cwd = kernel.get(jobExecutorKey).resolveCwd?.(route.workerId, route.runtimeOverride, requested);
        if (!cwd) throw new Error("此成员不支持选择工作目录。");
        return cwd;
      },
      ...(updates && { updates: (input: unknown) => updates.request(input) }),
      ...(admin.stop && { stop() {
        if (updates?.snapshot().busy === "installing") throw new Error("正在安装更新，请完成后再停止。");
        admin.stop!();
      } }),
      apply: reload,
    }, {
      ...(history && { history: messages }),
      ...(debug && { debug }),
      memory: {
        review: () => assistant.reviewMemory(signal),
        list: () => memoryFiles(kernel).list(),
        save: (input) => memoryFiles(kernel).save(input),
      },
      session(action) {
        if (action === "interrupt") assistant.interrupt();
        else { assistant.newConversation(); void greet(channels.get("local")); }
      },
    });
    if (history) delete history.previous;
    onListen?.(url);
    const proxy = admin?.access?.origin;
    console.log("Pasa · " + (proxy ? proxy + "  ·  Upstream / 代理上游 " + url : url));
    if (admin?.access) {
      const { host, origin } = admin.access;
      console.log("Console password required · 控制台需要密码");
      if (origin) console.log("Preserve the public Host in the reverse proxy · 反向代理需保留原 Host");
      else if (host === "0.0.0.0") console.warn("Open http://<server-ip>:" + (new URL(url).port || 80) +
        " on a trusted network only. Plain HTTP · 请用服务器 IP 访问，仅限可信内网，公网请使用 HTTPS 反向代理。");
      if (process.stdout.isTTY) console.log("Stop · 停止   Ctrl+C  /  Web");
    } else if (process.stdout.isTTY) console.log("Stop · 停止   Ctrl+C  /  pasa stop --port " + (new URL(url).port || 80));
  }

  function admit(source: Endpoint, message: ChannelMessage) {
    const { address, ownerId, owner } = source;
    if (!same(message.address, address) || !same(message.from, address)
        || message.address.conversationId !== address.conversationId || message.from.externalUserId !== ownerId) return;
    const incoming = incomingKey(owner, message.id);
    if (receipts.get(incoming)) return;
    if (!admitted.has(incoming)) {
      approvals?.accepted(owner);
      const traceId = randomUUID();
      admitted.set(incoming, traceId);
      if (!/^\/mesh(?:\s|$)/.test(message.text.trim())) inbox.receive("user", traceId, message.text);
    }
    return incoming;
  }

  async function respond(source: Endpoint, message: ChannelMessage) {
    // Unbuffered and third-party adapters can just yield directly.
    const incoming = admit(source, message);
    if (!incoming) return;
    const traceId = admitted.get(incoming)!;
    admitted.delete(incoming);
    const { owner } = source;
    receipts.set(incoming, traceId);
    const line = message.text.trim();
    if (/^\/mesh(?:\s|$)/.test(line)) {
      const reply = await approvals?.command(owner, line) ?? { text: "此会话未启用 Mesh。 / Mesh unavailable here." };
      if (source.channel === "web") record({ ...sender(source), id: message.id, role: "user",
        text: line, status: "received", at: Date.now() });
      try {
        await deliver(source, { ...reply, kind: "system" }, false, "out:" + randomUUID(), undefined, message.id);
      } catch { console.warn("Mesh 审批回执未送达，请在 Web 查看。"); }
      return;
    }
    remember(traceId, source, message.id);
    const isCommand = line.startsWith("/") && !/^\/job(?:\s|$)/.test(line);
    const started = performance.now();
    const id = viewId(source, message.id);
    const responseId = "out:" + randomUUID();
    const meta = { ...sender(source), traceId, at: Date.now() };
    record({
      ...meta, id, role: "user", text: line, status: "received",
      ...(message.replyTo && { replyTo: viewId(source, message.replyTo) }),
    });
    if (!isCommand) record({ ...meta, id: responseId, role: "pa", replyTo: id, text: "", status: "pending" });
    let failed = false;
    let response: Response;
    try {
      if (isCommand) {
        const text = await command(kernel, line, signal, traceId, updates);
        if (line === "/new") void greet(source, message.id);
        response = { text: text || "已处理", kind: "system" };
      } else {
        userTurns.add(traceId);
        const reply = await assistant.receive({
          kind: "user", sender: source.peer, channel: channelName[source.channel],
          ...(source.channel === "web" && message.workerCwd && { workerCwd: message.workerCwd }),
        }, line, traceId, signal);
        failed = !!reply.dispatchError;
        response = replyBody(reply);
      }
    } catch (error) {
      if (signal.aborted) return;
      failed = true;
      const text = error instanceof Error && error.name === "AbortError" ? "已中断当前对话"
        : error instanceof RuntimeBusyError ? "原会话正在其他进程中使用，未能从历史继续。这条消息尚未提交给模型，请稍后重试。"
        : owner === "local" && isCommand && error instanceof Error ? error.message
        : "本次请求失败，请检查输入或本机运行状态。";
      response = { text, kind: "system" };
    } finally { userTurns.delete(traceId); }
    try {
      await send({ ...response, traceId }, { failed, id: responseId, durationMs: Math.round(performance.now() - started) });
    } catch {
      console.warn("前台回复未交付，请检查当前渠道");
    }
  }

  async function listen(source: Endpoint) {
    try {
      for await (const message of source.adapter.receive(signal, () => {
        status(source, "listening");
        approvals?.refresh();
      }, m => admit(source, m))) {
        if (signal.aborted) return;
        foreground++;
        try { await respond(source, message); } finally { foreground--; }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (source.owner === "local" || (!mirror && channels.size === 1)) throw error;
    }
    if (!signal.aborted && source.channel !== "web") {
      status(source, "error");
      console.warn(source.channel + " 连接断开，请检查渠道设置与凭据。");
    }
  }
  const greeting = initial ? greet() : undefined;
  const listeners = [...channels.values()].map(listen);
  webhooks?.start(async (event, stop) => {
    function validate() {
      stop.throwIfAborted();
      if (!webhooks?.valid(event)) throw new Error("Webhook no longer valid");
    }
    validate();
    // Pin real accounts before the first PA decision, including across restart.
    if (!route(event.traceId)) resolveRoute(event.traceId, event.recipients);
    // Receipt and destinations survive a restart between two channel sends.
    // Do not ask the PA for another decision while replaying a saved reply.
    let receipt = event.reply;
    if (!receipt) {
      const reply = await assistant.webhook(event, validate, stop);
      const jobId = reply.jobs[0]?.id;
      receipt = { text: reply.text, ...(reply.quiet && { quiet: true }), ...(jobId && { jobId }) };
      webhooks.checkpoint(event, receipt);
    }
    validate();
    const { jobId, quiet, text } = receipt;
    const { traceId } = event;
    const id = "webhook:" + event.id;
    const history = kernel.get(traceStoreKey).list({ traceId });
    const root = history.find(e => e.operation === "message" && e.plugin === "webhook");
    const recordTrace = kernel.get(shadowTraceKey);
    const span = recordTrace({
      traceId, jobId: jobId ?? null, spanId: randomUUID(), parentSpanId: root?.spanId ?? null,
      sessionId: root?.sessionId ?? null, causationId: history.at(-1)?.id ?? null,
      runtime: null, actor: "pa", operation: "delivery", plugin: "webhook", phase: "started", durationMs: null,
    });
    let sent = false;
    try {
      await send({ role: "pa", text, traceId, kind: "webhook", ...(quiet && { quiet }),
        ...(jobId && { jobIds: [jobId] }) }, { id, jobId: id });
      if (jobId) kernel.get(jobStoreKey).acknowledge(jobId);
      sent = true;
      return jobId ? { jobId } : {};
    } finally {
      recordTrace({ ...span, phase: sent ? "completed" : "failed", causationId: span.id,
        durationMs: Math.max(0, Date.now() - span.occurredAt) });
    }
  });
  const stopUpdates = updates?.start(assistant, () => web?.refresh());
  const close = prefs && startClock(kernel, prefs, inbox, announce, signal);
  try {
    await Promise.all(listeners);
  } finally {
    await webhooks?.close();
    approvals?.close();
    await stopUpdates?.();
    await close?.();
    await greeting;
  }
}
