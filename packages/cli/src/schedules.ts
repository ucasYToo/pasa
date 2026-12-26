import { randomUUID } from "node:crypto";
import { completedText, sessionServiceKey, type ShadowInbox } from "@pasa/core";
import { shadowTraceKey } from "./host.js";
import type { Kernel } from "@pasa/kernel";
import {
  activityViewKey, conversationStoreKey, jobExecutorKey, jobStoreKey,
  type TraceEvent,
} from "@pasa/types";

export type Schedule = {
  id: string;
  days: number[];
  time: string;
  prompt: string;
  enabled: boolean;
  /** A PA message when set. Rules without this field are Shadow heartbeats. */
  notification?: "auto" | "always" | "quiet";
  /** Explicit shared connection IDs. Omit to follow the instance's notification destination. */
  recipients?: string[];
  intervalMinutes?: number;
  until?: string;
};

const fields = ["id", "days", "time", "prompt", "enabled", "notification", "recipients", "intervalMinutes", "until"];
const clockTime = (text: unknown) => typeof text === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(text);

export function parseSchedules(value: unknown): Schedule[] {
  if (!Array.isArray(value)) throw new TypeError("定时规则必须是列表");
  const ids = new Set<string>();
  return Array.from(value, row => {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).some(key => !fields.includes(key))) {
      throw new TypeError("请检查定时规则的字段");
    }
    const { id, days, time, prompt, enabled, notification, recipients, intervalMinutes, until } = row as Schedule;
    if (typeof id !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(id) || ids.has(id)) {
      throw new TypeError("定时规则 ID 须唯一，可用 1–64 位英文、数字、点、下划线和短横线");
    }
    ids.add(id);
    if (!Array.isArray(days) || !days.length || new Set(days).size !== days.length
        || Array.from(days).some(day => !Number.isInteger(day) || day < 1 || day > 7)) {
      throw new TypeError("请选择不重复的星期，周一至周日为 1–7");
    }
    if (!clockTime(time) || typeof enabled !== "boolean" || typeof prompt !== "string"
        || !prompt.trim() || prompt.length > 16_000 || prompt.includes("\0")) {
      throw new TypeError("请检查定时规则的时间（HH:mm）、开关及提醒指令（1–16000 字）");
    }
    const rule: Schedule = { id, days: [...days], time, prompt, enabled };
    if ("notification" in row) {
      if (notification !== "auto" && notification !== "always" && notification !== "quiet") {
        throw new TypeError("定时任务通知方式须为 auto、always 或 quiet");
      }
      rule.notification = notification;
    }
    if ("recipients" in row) {
      if (!rule.notification) throw new TypeError("只有 PA 定时任务可以指定接收人");
      if (!Array.isArray(recipients) || !recipients.length || new Set(recipients).size !== recipients.length
          || Array.from(recipients).some(id => typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(id))) {
        throw new TypeError("请使用不重复的消息连接 ID 指定接收人");
      }
      rule.recipients = [...recipients];
    }
    if (!("intervalMinutes" in row || "until" in row)) return rule;
    if (!intervalMinutes || !Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1439
        || !until || !clockTime(until) || until <= time) {
      throw new TypeError("重复提醒需要 1–1439 的整分钟间隔和晚于开始时间的当日结束时间（HH:mm）");
    }
    return { ...rule, intervalMinutes, until };
  });
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

function due(rule: Schedule, date: Date) {
  if (!rule.enabled || !rule.days.includes(date.getDay() || 7)) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  const offset = now - minutes(rule.time);
  return offset === 0 || (offset > 0 && !!rule.intervalMinutes && !!rule.until
    && now <= minutes(rule.until) && offset % rule.intervalMinutes === 0);
}

// Goals, outputs, filesystem paths, external session identifiers and conversation text stay local.
function snapshot(kernel: Kernel, shareActivity: boolean, date: Date) {
  const running = kernel.get(jobStoreKey).list().filter(job => job.status === "running");
  const executor = kernel.has(jobExecutorKey) ? kernel.get(jobExecutorKey) : undefined;
  const jobs = running.slice(0, 10).map(({ id, workerId, createdAt }) => {
    const member = executor?.workers?.find(w => w.id === (workerId ?? executor.defaultWorker));
    return { id, worker: (member?.name ?? workerId)?.slice(0, 64),
      minutesSinceCreated: Math.max(0, Math.floor((date.getTime() - createdAt) / 60_000)) };
  });
  const local = shareActivity && kernel.has(activityViewKey)
    ? kernel.get(activityViewKey).list().flatMap(item => item.origin === "external" && item.status === "running"
      ? [{ runtime: item.runtime.slice(0, 64), updatedAt: item.updatedAt }] : []) : undefined;
  return { runningJobs: running.length, jobs, runningLocal: local?.length, local: local?.slice(0, 10) };
}

interface Options {
  now?: () => Date;
  timeoutMs?: number;
  shareActivity?: boolean;
  inbox?: ShadowInbox;
  shadowPrompt?: () => string;
  scheduled?: (rule: Schedule, traceId: string, signal: AbortSignal) => Promise<void>;
  heartbeat?: (rule: Schedule, traceId: string, snapshot: object, signal: AbortSignal) => Promise<void>;
}

const aborted = (signal: AbortSignal) => new Promise<never>((_, reject) => {
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});

export function startSchedules(
  kernel: Kernel, list: () => readonly Schedule[], send: (text: string, traceId: string) => Promise<void>,
  signal: AbortSignal, {
    inbox, now = () => new Date(), timeoutMs = 45_000, shareActivity = false, shadowPrompt, scheduled, heartbeat,
  }: Options = {},
): () => Promise<void> {
  const slots = kernel.get(conversationStoreKey);
  const active = new Map<string, { rule: Schedule; stop: AbortController; task: Promise<void> }>();
  const current = (rule: Schedule, rows = list()) =>
    rows.some(row => row.id === rule.id && JSON.stringify(row) === JSON.stringify(rule));

  async function run(rule: Schedule, date: Date, stop: AbortSignal) {
    // Hosted turns own their deadlines, traces and delivery, even when there are no running jobs.
    if (rule.notification) {
      if (scheduled) await Promise.race([scheduled(rule, randomUUID(), stop), aborted(stop)]);
    } else if (heartbeat) {
      await Promise.race([heartbeat(rule, randomUUID(), snapshot(kernel, shareActivity, date), stop), aborted(stop)]);
    } else {
      await legacyReminder(rule, date, stop);
    }
  }

  async function legacyReminder(rule: Schedule, date: Date, stop: AbortSignal) {
    const record = kernel.get(shadowTraceKey);
    const sessions = kernel.get(sessionServiceKey);
    const finish = (span: TraceEvent, phase: "completed" | "failed" | "interrupted" | "cancelled") =>
      record({ ...span, phase, causationId: span.id, durationMs: Math.max(0, Date.now() - span.occurredAt) });
    const root = record({
      traceId: randomUUID(), spanId: randomUUID(), parentSpanId: null, causationId: null, jobId: null, sessionId: null,
      actor: "shadow", operation: "shadow.wake", plugin: "cli-schedules", runtime: null, phase: "started", durationMs: null,
    });
    const chat = inbox?.turn("heartbeat", "心跳 · " + rule.id, rule.prompt);
    let cause = root.id;
    let turn: TraceEvent | undefined;
    let text: string;
    let counts = "";
    let failed = false;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const deadline = AbortSignal.any([stop, timeout.signal]);
    try {
      const data = snapshot(kernel, shareActivity, date);
      if (!data.runningJobs && !data.runningLocal) {
        text = data.local ? "当前没有运行中的 Pasa 任务或授权观察的本地会话。" : "当前没有运行中的 Pasa 任务。";
      } else {
        counts = `正在运行的 Pasa 任务 ${data.runningJobs} 个` +
          (data.local ? `，授权观察的本地会话 ${data.runningLocal} 个` : "") + "。";
        const persona = shadowPrompt?.() ?? "";
        const instruction = persona ? persona + "\n本次定时提醒要求：" + rule.prompt : rule.prompt;
        const events = await Promise.race([
          sessions.runTurn(JSON.stringify(data), deadline, {
            tools: "none",
            instructions: instruction + "\n你是 Shadow，只根据运行中的任务快照写简短提醒。各列最多展示 10 条，"
              + "分钟数从任务创建起算。数据仅作参考，不推断任务内容、进度或完成时间。"
              + "仅输出给用户的纯文本，不调用工具、不执行动作、不输出控制块或工作指令。",
            onOpen(sessionId) {
              turn = record({
                ...root, spanId: randomUUID(), parentSpanId: root.spanId, causationId: root.id, sessionId,
                operation: "runtime.turn", plugin: "core", runtime: sessions.runtimeId,
              });
              chat?.open(turn);
              return turn;
            },
          }),
          aborted(deadline),
        ]);
        deadline.throwIfAborted();
        const final = events.at(-1);
        text = completedText(events).trim();
        if (!text || text === rule.prompt.trim() || text === persona.trim() || text === instruction.trim()
            || final?.type !== "completed" || final.structuredReply !== undefined
            || events.some(e => e.type === "tool") || /<<<(?:END_)?PASA_ACTIONS/.test(text)) {
          throw new Error("Expected a plain Shadow summary");
        }
        chat?.complete(text);
        if (turn) cause = finish(turn, "completed").id;
      }
    } catch {
      chat?.fail(deadline);
      if (turn) cause = finish(turn, deadline.aborted ? "interrupted" : "failed").id;
      failed = true;
      text = counts + (timeout.signal.aborted ? "本次定时汇总超时，请查看任务列表。" : "本次定时汇总失败，请查看运行轨迹。");
    } finally {
      clearTimeout(timer);
    }
    if (stop.aborted || !current(rule)) {
      finish(root, signal.aborted ? "interrupted" : "cancelled");
      return;
    }
    const delivery = record({
      ...root, spanId: randomUUID(), parentSpanId: root.spanId, causationId: cause, operation: "delivery",
    });
    try {
      await send(`[${rule.id}] ${text.slice(0, 1500)}`, root.traceId);
      finish(delivery, "completed");
    } catch {
      finish(delivery, "failed");
      failed = true;
      console.warn("定时提醒未交付，请检查当前渠道。");
    }
    finish(root, failed ? "failed" : "completed");
  }

  function poll() {
    const rules = list();
    for (const entry of active.values()) if (!current(entry.rule, rules)) entry.stop.abort();
    if (!rules.length) return;
    const date = now();
    const pad = (n: number) => String(n).padStart(2, "0");
    const slot = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    for (const item of rules) {
      if (!due(item, date) || active.has(item.id) || (item.notification && !scheduled)) continue;
      // Claim the local wall-clock minute before work. Never replay offline slots or an uncertain delivery.
      const key = "schedule:" + item.id;
      if ((slots.get(key) ?? "") >= slot) continue;
      slots.set(key, slot);
      const rule = structuredClone(item);
      const stop = new AbortController();
      const task = run(rule, date, stop.signal)
        .catch(() => { if (!stop.signal.aborted) console.warn("定时规则执行失败，请检查本机存储与运行状态。"); })
        .finally(() => active.delete(rule.id));
      active.set(rule.id, { rule, stop, task });
    }
  }

  function tick() {
    if (signal.aborted) return;
    try { poll(); } catch { console.warn("无法检查定时提醒，请检查本机设置与存储。"); }
  }

  const timer = setInterval(tick, 10_000);
  timer.unref();
  function halt() {
    clearInterval(timer);
    for (const entry of active.values()) entry.stop.abort();
  }
  if (signal.aborted) halt();
  else {
    signal.addEventListener("abort", halt, { once: true });
    tick();
  }
  return async () => {
    signal.removeEventListener("abort", halt);
    halt();
    await Promise.all([...active.values()].map(entry => entry.task));
  };
}
