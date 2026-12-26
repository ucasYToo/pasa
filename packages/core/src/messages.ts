import { createHash } from "node:crypto";
import { isWorkerRuntimeOverride, type ConversationStore, type JobStore } from "@pasa/types";

export type Notification = "auto" | "always" | "quiet";
export type MessageSource =
  | { kind: "user"; channel: string; sender: string; workerCwd?: string }
  | { kind: "schedule"; name: string; notification: Notification; recipients?: readonly string[] }
  | { kind: "startup"; reason: "first" | "restart" | "new" | "daily" };

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function messageEnvelope(source: MessageSource, notes: string[], text: string): string {
  const tag = source.kind === "schedule" ? "scheduled-message" : source.kind + "-message";
  return "<system-reminder>\n" + escapeXml(notes.filter(Boolean).join("\n")) + "\n</system-reminder>\n"
    + "<" + tag + ">" + escapeXml(text) + "</" + tag + ">";
}

export function describe(source: MessageSource, labels?: ReadonlyMap<string, string>) {
  if (source.kind === "user") return "来自" + source.sender + "的" + source.channel + "消息";
  if (source.kind === "startup") return "系统启动 · " + {
    first: "首次启动", restart: "后台重启", new: "主人开启新会话", daily: "每日记忆整理完成",
  }[source.reason];
  return "定时任务 · " + source.name + " · " + {
    auto: "按需通知，没有值得提醒的变化请以 [quiet] 开头",
    always: "必须通知，请向用户汇报结果",
    quiet: "静默通知，请以 [quiet] 开头",
  }[source.notification] + (source.recipients?.length ? " · 已指定收件人 " + source.recipients.map(id => labels?.get(id) ?? id).join("、") : "");
}

// Persist the notification hint, never the scheduled prompt, in the routing store.
export class MessageHeaders {
  constructor(private jobs: JobStore, private routes: ConversationStore) {}

  remember(traceId: string, source: MessageSource, labels?: ReadonlyMap<string, string>) {
    if (source.kind === "schedule") this.routes.set("schedule-source:" + traceId, describe(source, labels));
  }

  source(traceId: string) {
    return this.routes.get("schedule-source:" + traceId);
  }

  // Keep only the routing constraints while a PA decision waits on Shadow.
  pending(traceId: string, route: Delegation) {
    const key = "pending-job:" + traceId;
    const value = JSON.stringify(route);
    const prior = this.routes.get(key);
    if (prior && prior !== value) throw new Error("待核实任务的委托条件不一致");
    if (!prior) this.routes.set(key, value);
    return !prior;
  }

  requested(traceId: string): Delegation | undefined {
    const route = this.routes.get("pending-job:" + traceId);
    return route ? JSON.parse(route) : undefined;
  }

  resolved(traceId: string) {
    this.routes.clear("pending-job:" + traceId);
  }

  latest() {
    return this.jobs.latestId?.() ?? Number(this.jobs.list().at(-1)?.id.slice(1) ?? 0);
  }

  forPA(label: string, traceId?: string) {
    const origin = traceId && this.source(traceId);
    const latest = this.latest();
    return "【" + label + (origin ? "｜" + origin : "") + "】\n当前最新任务编号：" + latest
      + "，如需派发新任务，从 " + (latest + 1) + " 开始依次编号。";
  }
}

// Read only the beginning of an already accepted assistant final, never quoted material or tool output.
export function notification(text: string) {
  const quiet = /^\s*\[quiet\]/.test(text);
  return quiet ? { quiet: true as const, text: text.replace(/^\s*\[quiet\]\s*/, "") } : { text };
}

export interface Delegation {
  workerId?: string;
  runtimeOverride?: string;
  /** Bound outside the model's messages and actions. */
  workerCwd?: string;
  continueFrom?: string;
  fresh?: boolean;
  key?: string;
  goalDigest?: string;
}

export function goalDigest(goal: string) {
  return createHash("sha256").update(goal).digest("hex");
}

export function routeHint(route?: Delegation) {
  if (!route) return "";
  return [
    route.workerId && "--worker " + route.workerId,
    route.runtimeOverride && "--runtime " + route.runtimeOverride,
    route.continueFrom && "--continue " + route.continueFrom,
    route.fresh && "--new",
    route.workerCwd && "已选择本次工作目录",
  ].filter(Boolean).join(" ");
}

// /job is shorthand for asking the PA to delegate. A request alone never creates a job.
export function delegation(text: string, workerCwd?: string) {
  if (!/^\/job(?:\s|$)/.test(text)) return;
  const usage = new Error("用法 /job [--worker ID [--runtime 运行时] [--continue jN | --new]] [--key 键] 任务内容");
  let goal = text.slice(4).trim();
  const options = new Map<string, string>();
  while (goal.startsWith("--")) {
    const match = /^--(worker|runtime|continue|new|key)?(?:\s+|$)/.exec(goal);
    if (!match) throw usage;
    goal = goal.slice(match[0].length);
    const name = match[1];
    if (!name) break; // -- terminates options for goals starting with a literal flag.
    if (options.has(name)) throw usage;
    const value = name === "new" ? "" : /^\S+/.exec(goal)?.[0];
    if (value === undefined || value.startsWith("--")) throw usage;
    goal = goal.slice(value.length).trimStart();
    options.set(name, value);
  }
  const workerId = options.get("worker"), key = options.get("key");
  const runtimeOverride = options.get("runtime"), continueFrom = options.get("continue"), fresh = options.has("new");
  if (workerCwd !== undefined && (!fresh || !workerId || continueFrom || !workerCwd.trim())) {
    throw new Error("只能在 Worker 新会话中选择工作目录。");
  }
  if (!goal || (workerId && !/^[A-Za-z0-9._-]+$/.test(workerId)) || (!workerId && (runtimeOverride || continueFrom || fresh))
      || (runtimeOverride && !isWorkerRuntimeOverride(runtimeOverride))
      || (continueFrom && (fresh || !/^j[1-9]\d*$/.test(continueFrom) || !Number.isSafeInteger(Number(continueFrom.slice(1)))))) {
    throw usage;
  }
  const route: Delegation = {
    ...(workerId && { workerId }), ...(runtimeOverride && { runtimeOverride }),
    ...(workerCwd && { workerCwd }),
    ...(continueFrom && { continueFrom }), ...(fresh && { fresh }),
    ...(key && { key, goalDigest: goalDigest(goal) }),
  };
  return { route, text: "/job " + (workerId ? "--worker " + workerId + " " : "") + goal };
}
