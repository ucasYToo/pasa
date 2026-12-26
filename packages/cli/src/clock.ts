import { randomUUID } from "node:crypto";
import { assistantKey, defaultDailyMemory, sessionServiceKey, type Delivery, type ShadowInbox } from "@pasa/core";
import type { Kernel } from "@pasa/kernel";
import { conversationStoreKey } from "@pasa/types";
import { startSchedules } from "./schedules.js";
import type { Preferences } from "./settings.js";
import { workerMemoryReview } from "@pasa/executor-workers";

/** Read through to live preferences. Worker sessions need no restart for a review switch. */
export function reviewSettings(prefs: Preferences): Pick<Delivery, "dailyMemory" | "workerMemoryReview"> {
  return {
    dailyMemory: () => prefs.active.dailyMemory ?? defaultDailyMemory,
    workerMemoryReview(id) {
      const worker = prefs.active.workers.find(w => w.id === id);
      return !!worker && workerMemoryReview(worker);
    },
  };
}

/** Once per local day, including when the owner moves the time after a successful run. */
export function startClock(
  kernel: Kernel, prefs: Preferences, inbox: ShadowInbox, announce: NonNullable<Delivery["announce"]>,
  signal: AbortSignal, now = () => new Date(),
) {
  const assistant = kernel.get(assistantKey);
  const slots = kernel.get(conversationStoreKey);
  const live = !kernel.get(sessionServiceKey).runtimeId?.startsWith("fake-");
  const liveShadow = !assistant.shadowStatus().runtimeId?.startsWith("fake-");
  let attempted: string | undefined;
  let night: Promise<void> | undefined;
  function tick() {
    if (!live || signal.aborted) return;
    const d = now();
    const settings = prefs.active.dailyMemory ?? defaultDailyMemory;
    const time = settings.time;
    if (d.getHours() !== Number(time.slice(0, 2)) || d.getMinutes() !== Number(time.slice(3))) return;
    const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].join("-");
    if (attempted === day || slots.get("daily:last") === day) return;
    // PA may have committed before a restart interrupted a private Worker review.
    if (new Date(Number(slots.get("daily:boundary"))).toDateString() === d.toDateString()) return;
    attempted = day;
    night = assistant.rollover(randomUUID(), signal, d, settings).then(() => {
      slots.set("daily:last", day);
    }).catch(() => {
      if (!signal.aborted) console.warn("记忆整理未完成，请查看运行轨迹。");
    });
  }
  tick();
  const timer = setInterval(tick, 10_000);
  timer.unref();
  const stop = startSchedules(kernel, () => prefs.active.schedules, async (text, id) => {
    await announce(id, { text, jobs: [] }, "reminder");
  }, signal, {
    now, inbox, ...prefs.active.shadow, shadowPrompt: () => prefs.active.shadowPrompt,
    async scheduled(rule, id, cancel) {
      inbox.receive("user", id, rule.prompt);
      const targets = rule.recipients && { recipients: rule.recipients };
      const reply = await assistant.receive({
        kind: "schedule", name: rule.id, notification: rule.notification ?? "auto", ...targets,
      }, rule.prompt, id, cancel);
      // The PA may override this delivery without changing the saved rule.
      if (!cancel.aborted) await announce(id, { ...reply, ...(!reply.recipients && targets) }, "schedule");
    },
    ...(liveShadow && { heartbeat: (rule, id, snapshot, cancel) =>
      assistant.heartbeat("心跳 · " + rule.id, rule.prompt, snapshot, id, cancel) }),
  });
  return async () => {
    clearInterval(timer);
    await Promise.all([stop(), night]);
  };
}
