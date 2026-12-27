import { shadowSessionKey } from "./shadow-runtime.js";
import { randomUUID } from "node:crypto";
import { assistantKey, defaultDailyMemory, patrolKey, recordedObservation, sessionServiceKey, shadowWakeEvent, workerDayStart, type Delivery } from "@pasa/core";
import type { Kernel } from "@pasa/kernel";
import { findingEvent, notificationEvent, goalsKey, type Finding } from "@pasa/shadow-goals";
import {
  activityViewKey, checkStoreKey, debugStoreKey, conversationStoreKey, createServiceKey, definePlugin, jobStoreKey,
  jobExecutorKey, memoryFileLimit, memoryStoreKey, traceEvent, traceStoreKey, type MemoryScope, type TraceEvent, type TraceInput,
} from "@pasa/types";

// Host-generated Shadow turns join the same live stream as plugin and runtime events.
export const shadowTraceKey = createServiceKey<(input: TraceInput) => TraceEvent>("pasa.shadow.trace");

export const insightPlugin = definePlugin({
  manifest: {
    id: "shadow-insights", version: "0.1.0", apiVersion: "^1.0.0",
    requires: { services: { [traceStoreKey]: "^1.0.0" } },
    provides: { [shadowTraceKey]: "1.0.0" },
  },
  setup(ctx) {
    const store = ctx.get(traceStoreKey);
    ctx.provide(shadowTraceKey, input => {
      const event = store.append(input);
      void ctx.emit(traceEvent, event).catch(() => console.warn("Trace observer failed"));
      return event;
    });
    async function observe(traceId: string, parent?: TraceEvent) {
      const event = store.append({
        operation: parent ? "shadow.wake" : "shadow.research",
        actor: "shadow", plugin: parent ? "shadow-triggers" : "shadow-goals",
        traceId, spanId: randomUUID(),
        sessionId: parent?.sessionId ?? null, jobId: null,
        parentSpanId: parent?.spanId ?? null, causationId: parent?.id ?? null,
        runtime: parent?.runtime ?? null, phase: "observed", durationMs: null,
      });
      await ctx.emit(traceEvent, event);
    }
    ctx.on(findingEvent, (finding) => observe(finding.traceId));
    ctx.on(notificationEvent, async ({ traceId, phase, durationMs }) => {
      const parent = store.list({ traceId })[0];
      const event = store.append({
        traceId, spanId: randomUUID(), parentSpanId: parent?.spanId ?? null, causationId: parent?.id ?? null,
        operation: "delivery", actor: "pa", plugin: "shadow-goals", sessionId: null, jobId: null,
        runtime: null, phase, durationMs,
      });
      await ctx.emit(traceEvent, event);
    });
    ctx.on(shadowWakeEvent, async ({ changes }) => {
      for (const change of changes) await observe(change.trace.traceId, change.trace);
    });
  },
});

export function startHost(kernel: Kernel, delivery: Delivery, notify: (finding: Finding) => void | Promise<void>) {
  // Bind before assistant.start can recover work, even without a Web client.
  const debug = kernel.has(debugStoreKey) ? kernel.get(debugStoreKey) : undefined;
  const services = [kernel.get(sessionServiceKey)];
  if (kernel.has(shadowSessionKey)) services.push(kernel.get(shadowSessionKey));
  function bindInspector() {
    for (const service of services) {
      if (debug?.enabled) service.inspector = debug.inspect;
      else delete service.inspector;
    }
  }
  if (debug) bindInspector();

  const activities = kernel.has(activityViewKey) && kernel.get(activityViewKey);
  kernel.get(assistantKey).start({
    ...delivery,
    activityContext() {
      if (!activities) return "";
      const data = activities.list().flatMap((item) => item.origin === "external"
        ? [{ runtime: item.runtime, status: item.status, updatedAt: item.updatedAt }] : []).slice(0, 10);
      return data.length ? JSON.stringify(data) : "";
    },
  });
  if (kernel.has(goalsKey)) kernel.get(goalsKey).start(notify, kernel.get(conversationStoreKey).get("channel:owner"));
  if (!debug) return undefined;
  return {
    get enabled() { return debug.enabled; },
    persistent: debug.persistent,
    setEnabled(value: boolean) {
      debug.setEnabled(value);
      bindInspector();
    },
    read: (traceId: string, spanId: string) => debug.read(traceId, spanId),
    observation: (traceId: string, spanId: string) => debug.enabled ? recordedObservation(debug.read(traceId, spanId)) : undefined,
  };
}

/** A single real PA turn at service boot. Do not treat a page load as a restart. */
export async function announceStartup(kernel: Kernel, signal: AbortSignal,
  deliver: (text: string, traceId: string, durationMs: number, quiet: boolean, recipients?: readonly string[]) => void | Promise<void>, reason?: "new") {
  const runtime = kernel.get(sessionServiceKey).runtimeId;
  if (!runtime || runtime.startsWith("fake-")) return;
  const traceId = randomUUID();
  const started = performance.now();
  try {
    const reply = await kernel.get(assistantKey).startup(traceId, signal, reason);
    if (signal.aborted) return;
    if (reply.dispatchError) throw new Error("Invalid greeting");
    await deliver(reply.text, traceId, Math.round(performance.now() - started), !!reply.quiet, reply.recipients);
  } catch {
    if (!signal.aborted) console.warn("主 Agent 启动问候未完成，可在主会话查看记录。");
  }
}

export function findingText(f: Finding) {
  return `[${f.goalId}/${f.id}] ${f.file} · ${f.summary}\n${f.reason}。\n${f.evidence}`;
}

/** History is exposed only through the explicit memory editor, never the general snapshot. */
export function memoryFiles(kernel: Kernel) {
  const memory = kernel.get(memoryStoreKey);
  const store = memory.files;
  if (!store) throw new TypeError("当前存储插件不支持文件式记忆");
  const workers = kernel.get(jobExecutorKey).workers ?? [{ id: "default" }];
  const scopes: MemoryScope[] = ["pa", "shadow", ...workers.map(w => `worker:${w.id}` as const)];
  const list = () => ({
    ...(memory.roleDirectory && { directories: Object.fromEntries(scopes.map(s => [s, memory.roleDirectory!(s)])) }),
    scopes: [...scopes], maxLength: memoryFileLimit, files: scopes.flatMap(scope => store.list(scope)),
  });
  return {
    list,
    save(input: unknown) {
      if (!input || typeof input !== "object" || !("scope" in input) || !scopes.some(scope => scope === input.scope)) {
        throw new TypeError("请选择当前配置中的记忆成员");
      }
      store.save(input);
      return list();
    },
  };
}

export function snapshot(kernel: Kernel, plugins: readonly string[], dailyMemoryTime = defaultDailyMemory.time) {
  const goals = kernel.has(goalsKey) ? kernel.get(goalsKey) : undefined;
  const patrol = kernel.has(patrolKey) ? kernel.get(patrolKey) : undefined;
  const executor = kernel.get(jobExecutorKey);
  const jobs = kernel.get(jobStoreKey).list().map(original => {
    const { key, sessionScope, ...job } = original;
    return { ...job, canContinue: !job.externalSource && (executor.canContinue?.(original) ?? false),
      ...(!job.externalSource && executor.canFollowUp?.(original, () => kernel.get(traceStoreKey).list({ jobId: job.id })) && { canFollowUp: true }),
      ...(job.status === "failed" && { output: job.workerId?.startsWith("pack.")
        ? "未收到对方答复，请在 Mesh 查看状态。 / No reply received. Check Mesh for details."
        : "执行失败，请检查本机运行状态。" }) };
  });
  return {
    jobs, dailyMemoryTime,
    workerDayStart: workerDayStart(new Date(), dailyMemoryTime, Number(kernel.get(conversationStoreKey).get("daily:boundary"))),
    workerConcurrency: executor.concurrency ?? 1, plugins, runtime: kernel.get(sessionServiceKey).runtimeId,
    session: kernel.get(assistantKey).status(), shadowSession: kernel.get(assistantKey).shadowStatus(), memoryIndex: kernel.get(assistantKey).memoryIndex(),
    activities: kernel.has(activityViewKey) ? kernel.get(activityViewKey).list() :
      jobs.map((j) => ({ origin: "pasa", access: "managed", jobId: j.id, status: j.status, summary: j.goal, updatedAt: j.updatedAt })),
    patrol: patrol && { at: patrol.lastWake(), running: patrol.inspect().length },
    goals: goals?.list() ?? [], findings: goals?.history() ?? [],
    memory: kernel.get(memoryStoreKey).list(),
    checks: kernel.get(checkStoreKey).list().map(({ id, question, status, traceId, createdAt }) =>
      ({ id, question, status, traceId, createdAt })),
  };
}

/** One owner per database. CLI and loopback Web are the same local owner. */
export function bindOwner(kernel: Kernel, owner = "local") {
  const store = kernel.get(conversationStoreKey);
  const bound = store.get("channel:owner");
  const legacy = !bound && (kernel.get(jobStoreKey).list().length || kernel.get(memoryStoreKey).list().length
    || kernel.get(traceStoreKey).list().length);
  if ((bound && bound !== owner) || (legacy && owner !== "local")) {
    throw new Error("此数据库已绑定其他会话，请为当前渠道配置独立的数据库。");
  }
  store.set("channel:owner", owner);
}
