import { randomUUID } from "node:crypto";
import {
  activityViewKey,
  definePlugin,
  externalSessionEvent,
  jobStoreKey,
  observationProviderKey,
  traceEvent,
  traceStoreKey,
  toolMetadata,
  type Activity,
  type ExternalSession,
  type ExternalSessionEvent,
  type Job,
  type SessionObservation,
  type TraceEvent,
} from "@pasa/types";

function mergeActivities(jobs: readonly Job[], sessions: Iterable<ExternalSession>): Activity[] {
  const activities: Activity[] = jobs.map(({ id, goal, status, updatedAt }) => ({
    origin: "pasa", access: "managed", jobId: id, summary: goal, status, updatedAt,
  }));
  for (const { runtime, machine, sessionId, instanceId, workspace, summary, status, updatedAt } of sessions) {
    activities.push({
      origin: "external", access: "observe", runtime, machine, sessionId, instanceId, workspace, summary, status, updatedAt,
    });
  }
  return activities.sort((a, b) => b.updatedAt - a.updatedAt);
}

interface Instance {
  origin: SessionObservation["origin"];
  jobId?: string;
  readonly pending: SessionObservation[];
  readonly seen: Set<string>;
  root?: TraceEvent;
  last?: TraceEvent;
}

function normalize(event: SessionObservation): SessionObservation | undefined {
  const { runtime, machine, sessionId, instanceId, workspace, eventId, sequence, updatedAt, status, summary, kind } = event;
  if (![runtime, machine, sessionId, instanceId, eventId].every((id) => typeof id === "string" && id.trim())) return;
  if (!Number.isSafeInteger(sequence) || sequence < 0 || !Number.isFinite(updatedAt)) return;
  if (!["running", "waiting-input", "completed", "error", "unknown"].includes(status)) return;
  if (!["session.start", "session.end", "turn.start", "turn.stop", "state"].includes(kind)) return;
  if (summary !== null && typeof summary !== "string") return;
  const origin = event.origin ?? "unknown";
  if (!["external", "worker", "pa", "unknown"].includes(origin)) return;
  if (event.jobId && origin !== "worker") return;
  return {
    runtime, machine, sessionId, instanceId, workspace, eventId, sequence, updatedAt, status, summary, kind, origin,
    ...toolMetadata(event.toolName),
    ...(event.modelCall === true && { modelCall: true, ...(event.usage && { usage: event.usage }) }),
    ...(origin === "worker" && event.jobId && { jobId: event.jobId }),
  };
}

export const sessionObserverPlugin = definePlugin({
  manifest: {
    id: "session-observer",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    requires: {
      services: {
        [observationProviderKey]: "^1.0.0",
        [jobStoreKey]: "^1.0.0",
        [traceStoreKey]: "^1.0.0",
      },
    },
    provides: { [activityViewKey]: "1.0.0" },
  },
  schema: {
    parse(input) {
      if (input && typeof input === "object" && "registered" in input && input.registered === true) return null;
      if (!input || typeof input !== "object" || !("workspaces" in input)
          || !Array.isArray(input.workspaces) || !input.workspaces.length
          || !input.workspaces.every((id): id is string => typeof id === "string" && !!id.trim())) {
        throw new TypeError("Observation requires explicit workspace IDs");
      }
      return Object.freeze([...new Set(input.workspaces)]);
    },
  },
  async setup(ctx, workspaces) {
    const provider = ctx.get(observationProviderKey);
    if (!workspaces && !provider.authorized) throw new Error("Missing runtime registration checks");
    const jobs = ctx.get(jobStoreKey);
    const traces = ctx.get(traceStoreKey);
    const instances = new Map<string, Instance>();
    const sessions = new Map<string, ExternalSessionEvent>();
    let active = true;

    async function flush(instance: Instance): Promise<void> {
      const { origin, jobId } = instance;
      if (origin === "unknown") return;
      const job = jobId ? jobs.get(jobId) : undefined;
      const pending = instance.pending;
      const first = pending[0];
      if (!first) return;
      const workerTurn = job && [...traces.list({ jobId: job.id })].reverse().find((entry) =>
        entry.operation === "runtime.turn" && entry.sessionId === first.sessionId && entry.phase === "started");
      if (origin === "worker" && (!job || (!workerTurn && job.sessionId !== first.sessionId))) return;
      if (workerTurn && workerTurn.runtime !== first.runtime) return;
      const batch = pending.splice(0).sort((a, b) => a.sequence - b.sequence);
      for (const item of batch) {
        if (!active) return;
        const identity = JSON.stringify([item.runtime, item.machine, item.sessionId]);
        const previous = sessions.get(identity);
        if (previous && item.sequence <= previous.sequence) continue;
        const parent = instance.root ?? workerTurn;
        const trace = Object.freeze(traces.append({
          traceId: job?.traceId ?? parent?.traceId ?? randomUUID(),
          spanId: randomUUID(), parentSpanId: parent?.spanId ?? null,
          causationId: instance.last?.id ?? parent?.id ?? null,
          sessionId: item.sessionId, jobId: job?.id ?? null, actor: origin,
          runtime: item.runtime, plugin: "session-observer",
          operation: item.toolName ? "tool" : item.modelCall ? "model" : item.kind === "state" ? "session.state" : item.kind,
          ...toolMetadata(item.toolName), ...(item.usage && { usage: item.usage }),
          phase: "observed", durationMs: null,
        }));
        instance.root ??= trace;
        instance.last = trace;
        const snapshot = Object.freeze({ ...item, origin, ...(jobId && { jobId }), trace });
        sessions.set(identity, snapshot);
        await Promise.all([ctx.emit(traceEvent, trace), ctx.emit(externalSessionEvent, snapshot)]);
      }
    }

    // A hook may arrive before the worker has persisted its new thread ID.
    ctx.on(traceEvent, async (entry) => {
      if (entry.operation !== "runtime.turn" || entry.phase !== "started" || !entry.jobId) return;
      for (const instance of instances.values()) {
        if (instance.jobId === entry.jobId && instance.pending.length) await flush(instance);
      }
    });
    const unsubscribe = await provider.subscribe(workspaces ?? [], async (input) => {
      if (!active || !(workspaces ? workspaces.includes(input.workspace) : provider.authorized!(input))) return;
      const event = normalize(input);
      if (!event) return;
      const key = JSON.stringify([event.runtime, event.machine, event.sessionId, event.instanceId]);
      let instance = instances.get(key);
      if (!instance) {
        instance = { origin: "unknown", pending: [], seen: new Set() };
        instances.set(key, instance);
      }
      if (instance.origin === "unknown" && event.origin !== "unknown") {
        instance.origin = event.origin;
      }
      if (event.origin !== "unknown" && event.origin !== instance.origin) return;
      if (event.jobId) {
        if (instance.jobId && event.jobId !== instance.jobId) return;
        instance.jobId = event.jobId;
      }
      if (!instance.seen.has(event.eventId)) {
        instance.seen.add(event.eventId);
        instance.pending.push(event);
      }
      if (instance.pending.length) await flush(instance);
    });
    ctx.onDispose(() => {
      active = false;
      sessions.clear();
      instances.clear();
      return unsubscribe();
    });
    ctx.provide(activityViewKey, {
      list: () => mergeActivities(jobs.list(), !workspaces && provider.history
        ? provider.history() : [...sessions.values()].filter((entry) => entry.origin === "external")),
    });
  },
});
