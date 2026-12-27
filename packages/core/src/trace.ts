import { randomUUID } from "node:crypto";
import { toolMetadata, type Job, type MeshRelease, type RuntimeEvent, type TraceContext, type TraceEvent, type TraceInput, type TraceOperation, type TraceStore } from "@pasa/types";

type Outcome = Exclude<TraceInput["phase"], "started" | "observed">;

export class ExecutionTrace {
  private readonly tools = new Map<string, TraceEvent>();

  detail(turn: TraceContext, event: Extract<RuntimeEvent, { type: "tool" | "usage" }>): void {
    const parent = this.store.list({ traceId: turn.traceId }).find((e) => e.spanId === turn.spanId);
    if (!parent) return;
    if (event.type === "usage") {
      this.record({
        ...parent, spanId: randomUUID(), parentSpanId: parent.spanId, causationId: parent.id,
        operation: "model", phase: "observed", usage: event.usage,
      });
      return;
    }
    const key = turn.spanId + ":" + event.id;
    const start = this.tools.get(key);
    if (start && event.phase !== "started") {
      this.end(start.toolName ? start : { ...start, ...toolMetadata(event.toolName) }, event.phase);
      this.tools.delete(key);
      return;
    }
    const tool = this.record({
      ...parent, spanId: randomUUID(), parentSpanId: parent.spanId, causationId: parent.id,
      operation: "tool", phase: event.phase, ...toolMetadata(event.toolName),
    });
    if (event.phase === "started") this.tools.set(key, tool);
  }
  constructor(
    private readonly store: TraceStore,
    private readonly runtime: string | null,
    private readonly mainSession: () => string,
    private readonly publish: (event: TraceEvent) => void,
    private readonly shadowRuntime = runtime,
  ) {}

  private record(input: TraceInput): TraceEvent {
    const event = Object.freeze(this.store.append(input));
    this.publish(event);
    return event;
  }

  startup(traceId: string, operation: "pa.start" | "memory.daily" | "schedule" | "shadow.wake" = "pa.start"): TraceEvent {
    return this.record({
      traceId, spanId: randomUUID(), parentSpanId: null, causationId: null, jobId: null,
      sessionId: this.mainSession(), actor: operation === "shadow.wake" ? "shadow" : "pa", operation, phase: "started",
      durationMs: null, runtime: operation === "shadow.wake" ? this.shadowRuntime : this.runtime, plugin: "assistant",
    });
  }

  message(job?: Job, traceId?: string, plugin = "assistant"): TraceEvent {
    return this.record({
      traceId: job?.traceId ?? traceId ?? randomUUID(), spanId: randomUUID(), parentSpanId: null,
      causationId: null, jobId: job?.id ?? null, sessionId: this.mainSession(),
      actor: "user", operation: "message", phase: "started", durationMs: null,
      runtime: this.runtime, plugin,
    });
  }

  child(
    parent: TraceEvent,
    operation: TraceOperation,
    actor: TraceInput["actor"],
    plugin: string,
    sessionId: string | null = parent.sessionId,
    cause = parent.id,
    // Cross-agent wakeups inherit causality, not the caller's runtime.
    runtime = actor === "shadow" ? this.shadowRuntime : actor === "pa" ? this.runtime : parent.runtime,
  ): TraceEvent {
    return this.record({
      traceId: parent.traceId, spanId: randomUUID(), parentSpanId: parent.spanId,
      causationId: cause, jobId: parent.jobId, sessionId,
      actor, plugin, runtime, operation, phase: "started", durationMs: null,
    });
  }

  end(span: TraceEvent, phase: Outcome = "completed"): TraceEvent {
    if (span.operation === "runtime.turn") {
      for (const [key, tool] of this.tools) {
        if (tool.parentSpanId !== span.spanId) continue;
        this.tools.delete(key);
        this.end(tool, "interrupted");
      }
    }
    return this.record({
      ...span, phase, causationId: span.id, durationMs: Math.max(0, Date.now() - span.occurredAt),
    });
  }

  history(job: Job) {
    return this.store.list({ jobId: job.id });
  }

  meshRelease(traceId: string, action: MeshRelease) {
    const history = this.store.list({ traceId });
    const root = [...history].reverse().find(e => e.operation === "message" && e.plugin === "mesh" && e.phase === "started");
    if (!root) return;
    const step = this.child(root, action === "pending" || action === "rejected" ? "approval" : "delivery",
      "pa", "mesh." + action, root.sessionId, history.at(-1)?.id);
    this.end(step, action === "rejected" ? "cancelled" : "completed");
  }

  dispatch(job: Job, source?: TraceEvent): TraceEvent {
    const prior = this.history(job);
    const existing = prior.find((event) => event.operation === "job.dispatch");
    if (existing) return existing;
    const message = source ?? this.message(job);
    const cause = source && [...this.store.list({ traceId: source.traceId })].reverse().find((entry) =>
      entry.operation === "runtime.turn" && entry.actor === "pa" && entry.phase === "completed");
    const dispatch = this.child({ ...message, jobId: job.id }, "job.dispatch", "pa", "assistant", message.sessionId,
      message.operation === "retry" ? message.id : cause?.id);
    this.end(dispatch);
    if (!source) this.end(message);
    return dispatch;
  }

  job(job: Job, operation: "job.execute" | "job.report" | "shadow.review" | "retry" | "job.cancel" | "job.resume" | "delivery", executorId?: string, runtime?: string): TraceEvent {
    const history = this.history(job);
    const parent = history.find((event) => event.operation === "job.dispatch") ?? this.dispatch(job);
    const worker = operation === "job.execute";
    const cause = [...history].reverse().find((event) => event.operation !== "message");
    return this.child(
      parent, operation, worker ? "worker" : operation === "shadow.review" ? "shadow" : "pa", executorId ?? "assistant",
      worker ? job.sessionId : parent.sessionId, cause?.id, runtime,
    );
  }

  recover(): void {
    // A process exit can leave open spans. Offline time is not execution time.
    for (const span of [...this.store.list({ openOnly: true })].reverse()) {
      this.record({ ...span, phase: "interrupted", causationId: span.id, durationMs: null });
    }
  }
}
