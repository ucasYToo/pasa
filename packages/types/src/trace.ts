import { createServiceKey, defineEvent } from "./plugin.js";

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly causationId: string | null;
  readonly sessionId: string | null;
  readonly jobId: string | null;
}

export type TraceOperation =
  | "message" | "schedule" | "shadow.brief" | "memory.daily" | "pa.start" | "memory.index" | "context" | "runtime.turn" | "model" | "tool" | "reply.parse" | "shadow.request"
  | "session.start" | "session.end" | "session.state" | "turn.start" | "turn.stop"
  | "job.dispatch" | "job.report" | "job.execute" | "job.resume" | "job.cancel"
  | "manage" | "approval" | "delivery" | "retry" | "shadow.review" | "shadow.observe" | "shadow.lookup" | "shadow.cancel" | "shadow.wake" | "shadow.research";

export interface Usage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly costUSD?: number;
}

export interface TraceInput extends TraceContext {
  readonly usage?: Usage;
  /** Provider-reported identifier only. Never arguments, command text or a call ID. */
  readonly toolName?: string;
  readonly actor: "user" | "pa" | "shadow" | "worker" | "system" | "external";
  readonly plugin: string;
  readonly runtime: string | null;
  readonly operation: TraceOperation;
  readonly phase: "started" | "completed" | "failed" | "cancelled" | "interrupted" | "observed";
  readonly durationMs: number | null;
}

/** Keep identifiers, never free-form tool descriptions, paths or URLs. */
export function toolMetadata(name: unknown): { toolName?: string } {
  return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(name) ? { toolName: name } : {};
}

export interface TraceEvent extends TraceInput {
  readonly id: string;
  readonly sequence: number;
  readonly occurredAt: number;
  readonly schemaVersion: 1;
}

export interface TraceFilter {
  readonly openOnly?: boolean;
  readonly jobId?: string;
  readonly traceId?: string;
  readonly sessionId?: string;
  readonly runtime?: string;
  readonly after?: number;
}

export interface TraceStore {
  append(event: TraceInput): TraceEvent;
  list(filter?: TraceFilter): readonly TraceEvent[];
}

export const traceStoreKey = createServiceKey<TraceStore>("pasa.trace.store");
export const traceEvent = defineEvent<TraceEvent>("pasa.execution.trace", 1);
