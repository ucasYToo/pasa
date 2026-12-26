import {
  activityViewKey,
  createServiceKey,
  defineEvent,
  definePlugin,
  externalSessionEvent,
  type Activity,
  type ActivityView,
  type ExternalSessionEvent,
} from "@pasa/types";

export const shadowWakeEvent = defineEvent<{
  readonly changes: readonly ExternalSessionEvent[];
}>("pasa.shadow.wake", 1);

export function runningActivities(view: ActivityView): readonly Activity[] {
  return view.list().filter((activity) => activity.status === "running");
}

export const patrolKey = createServiceKey<{
  inspect(): readonly Activity[];
  lastWake(): number | null;
}>("pasa.shadow.patrol");

const batchWindowMs = 100;
const minimumIntervalMs = 1_000;

export const shadowTriggersPlugin = definePlugin({
  manifest: {
    id: "shadow-triggers",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    provides: { [patrolKey]: "1.0.0" },
    requires: { services: { [activityViewKey]: "^1.0.0" } },
  },
  setup(ctx) {
    const view = ctx.get(activityViewKey);
    let lastWake: number | null = null;
    let running: readonly Activity[] = [];
    function patrol() {
      lastWake = Date.now();
      running = runningActivities(view);
    }
    const interval = setInterval(patrol, 60_000);
    interval.unref();
    ctx.onDispose(() => clearInterval(interval));
    ctx.provide(patrolKey, { inspect: () => running, lastWake: () => lastWake });
    const seen = new Set<string>();
    const pending: ExternalSessionEvent[] = [];
    let timer: NodeJS.Timeout | undefined;
    let nextWake = 0;

    function flush() {
      timer = undefined;
      nextWake = Date.now() + minimumIntervalMs;
      patrol();
      const changes = pending.splice(0);
      void ctx.emit(shadowWakeEvent, { changes }).catch(() => console.warn("Shadow wake handler failed"));
    }

    ctx.on(externalSessionEvent, (event) => {
      const { origin, runtime, machine, sessionId, instanceId, kind } = event;
      if (origin !== "external" || (kind !== "session.start" && kind !== "session.end")) return;
      const edge = JSON.stringify([runtime, machine, sessionId, instanceId, kind]);
      if (seen.has(edge)) return;
      seen.add(edge);
      pending.push(event);
      timer ??= setTimeout(flush, Math.max(batchWindowMs, nextWake - Date.now()));
    });
    ctx.onDispose(() => clearTimeout(timer));
  },
});
