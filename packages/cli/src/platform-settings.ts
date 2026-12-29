import { sessionServiceKey } from "@pasa/core";
import { workerMemoryReview } from "@pasa/executor-workers";
import type { Kernel } from "@pasa/kernel";
import { webhookKey } from "@pasa/channel-webhook";
import { localHooksKey } from "@pasa/observer-hooks";
import { debugStoreKey, jobExecutorKey, runtimeSelection, type RuntimeSelection } from "@pasa/types";
import { destinations, notificationTarget } from "./connections.js";
import type { Preferences } from "./settings.js";

// Settings are evidence for Shadow. Project individual fields, never the Web
// settings response, a runtime launch template, credentials or prompt bodies.
export function platformSettings(kernel: Kernel, prefs: Preferences, plugins: readonly string[],
    host: { autostart?: { snapshot(): { enabled: boolean; supported: boolean } } } = {}) {
  const { active, pending } = prefs.read();
  const { pa, shadow, shadowRuntime } = active;
  const runtime = kernel.get(sessionServiceKey).runtimeId;
  const executor = kernel.has(jobExecutorKey) ? kernel.get(jobExecutorKey) : undefined;
  const capabilities = new Map(executor?.workers?.map(w => [w.id, w.capabilities]));
  const debug = kernel.has(debugStoreKey) ? kernel.get(debugStoreKey) : undefined;
  const start = host.autostart?.snapshot();
  const hooks = kernel.has(localHooksKey) ? kernel.get(localHooksKey).snapshot() : undefined;

  function selection(id: string, role: RuntimeSelection) {
    const inherit = id === "inherit";
    const { model, effort } = runtimeSelection(role, inherit ? pa : undefined);
    // Some adapters accept custom URIs or paths as model names.
    return {
      runtime: inherit ? runtime : id,
      ...(model && /^[\w.+-]+$/.test(model) && { model }),
      ...(effort && /^[\w.-]+$/.test(effort) && { effort }),
    };
  }

  const targets = destinations(active);
  const counts = (channels: string[]) => {
    const totals: Record<string, number> = {};
    for (const channel of channels) totals[channel] = (totals[channel] ?? 0) + 1;
    return totals;
  };
  return {
    pa: { ...selection(pa.runtime, pa), customPrompt: !!active.paPrompt },
    shadow: {
      ...selection(shadowRuntime, shadow), customPrompt: !!active.shadowPrompt,
      reactive: shadow.reactive, proactive: shadow.proactive, shareActivity: shadow.shareActivity,
      timeoutMs: shadow.timeoutMs, intervalMs: shadow.intervalMs,
      cooldownMs: shadow.cooldownMs, dailyBudget: shadow.dailyBudget,
    },
    workers: active.workers.map(w => ({
      id: w.id, ...selection(w.runtime, w), timeoutMs: w.timeoutMs,
      memoryReview: workerMemoryReview(w) && !capabilities.get(w.id)?.includes("web.search"),
      capabilities: [...(capabilities.get(w.id) ?? [])],
    })),
    defaultWorker: active.defaultWorker,
    dailyMemory: { time: active.dailyMemory.time, customPrompt: !!active.dailyMemory.prompt },
    ...(executor && { workerConcurrency: executor.concurrency ?? 1 }),
    ...(kernel.has(webhookKey) && { webhooks: kernel.get(webhookKey).snapshot().hooks.map(
      ({ id, enabled, provider, dynamic, workerId, recipients }) => ({ id, enabled, provider, dynamic, workerId, recipients })) }),
    schedules: active.schedules.map(rule => ({
      id: rule.id, kind: rule.notification ? "pa" : "heartbeat", enabled: rule.enabled,
      days: [...rule.days], time: rule.time,
      ...(rule.intervalMinutes && { intervalMinutes: rule.intervalMinutes, until: rule.until }),
      ...(rule.notification && { notification: rule.notification }),
    })),
    channels: {
      shared: counts([...targets.values()].map(im => im.channel)),
      isolated: counts(active.connections.filter(c => c.isolated).map(c => c.im.channel)),
      defaultNotification: targets.get(notificationTarget(active))?.channel ?? "web",
    },
    ...(debug && { debug: { enabled: debug.enabled, persistent: debug.persistent } }),
    ...(start && { autostart: { supported: start.supported, enabled: start.enabled } }),
    ...(hooks && { observation: hooks.flatMap(row => {
      const { runtime, enabled, listening, registered, supported } = row as Record<string, unknown>;
      if (typeof runtime !== "string" || !/^[\w.-]+$/.test(runtime)
          || typeof enabled !== "boolean" || typeof listening !== "boolean"
          || typeof registered !== "boolean" || typeof supported !== "boolean") return [];
      return [{ runtime, supported, enabled, registered, listening }];
    }) }),
    plugins: [...plugins], pending,
  };
}
