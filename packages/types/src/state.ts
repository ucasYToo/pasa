import type { ExecutionPermission, MeshPort, MeshSource } from "./mesh.js";
import { createServiceKey, defineEvent } from "./plugin.js";
import type { TraceContext, TraceEvent } from "./trace.js";

/** The global console needs a count, never the request contents or approval token. */
export const meshPendingEvent = defineEvent<{ count: number }>("pasa.mesh.pending", 1);

export type JobOutcome = "succeeded" | "failed" | "cancelled";

/** The PA's assessment for delivery, independent of the Worker's execution status. */
export interface JobReport {
  readonly outcome: "done" | "partial" | "blocked" | "unknown";
  readonly text: string;
  readonly quiet?: boolean;
  readonly retry?: { readonly id?: string; readonly workerId: string; readonly goal: string };
}

/** Shadow's independent assessment before the PA prepares its report. */
export interface JobReview extends JobReport {
  readonly at: number;
  readonly missing?: string;
}

export interface WebhookSource {
  readonly kind: "webhook";
  /** Local hook ID, independent of any identity claimed in the payload. */
  readonly nodeId: string;
  readonly requestId: string;
  readonly name: string;
}

export interface Job {
  readonly externalSource?: MeshSource | WebhookSource;
  readonly permission?: ExecutionPermission;
  /** Transient, host-selected knowledge, never a stored task field. */
  readonly externalContext?: string;
  /** Ephemeral host capabilities, never accepted in a submitted task or persisted. */
  readonly meshNested?: boolean;
  readonly checkMeshRead?: () => void;
  readonly onMeshRead?: (path: string, text: string, firstLine?: number) => void;
  readonly workerId?: string;
  /** Explicit per-task choice, inherited by continuations without changing the Worker. */
  readonly runtimeOverride?: string;
  /** Absolute execution directory pinned by the host for the lifetime of a Worker session. */
  readonly cwd?: string;
  readonly retryOf?: string;
  readonly continueFrom?: string;
  readonly etaMinutes?: number;
  readonly id: string;
  readonly traceId: string;
  readonly goal: string;
  readonly key: string | null;
  readonly status: "queued" | "running" | "interrupted" | JobOutcome;
  readonly sessionId: string | null;
  readonly sessionScope: string | null;
  readonly output: string | null;
  readonly review?: JobReview;
  readonly report?: JobReport;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deliveredAt: number | null;
}

export interface JobSubmission {
  readonly externalSource?: MeshSource | WebhookSource;
  readonly permission?: ExecutionPermission;
  /** A PA-assigned ID is a precondition, never permission to skip or overwrite an ID. */
  readonly id?: string;
  readonly continueFrom?: string;
  /** Host-selected continuation by prior result, with no runtime thread to resume. */
  readonly followUp?: true;
  readonly etaMinutes?: number;
  readonly workerId?: string;
  readonly runtimeOverride?: string;
  /** Absolute execution directory pinned by the host for the lifetime of a Worker session. */
  readonly cwd?: string;
  readonly goal: string;
  readonly key: string;
}

export interface JobStore {
  /** Highest committed job number, or zero on a fresh store. */
  latestId?(): number;
  enqueue(goal: string, key?: string, traceId?: string, workerId?: string): Job;
  enqueueBatch(requests: readonly JobSubmission[], traceId?: string): readonly Job[];
  get(id: string): Job | undefined;
  list(): readonly Job[];
  claim(id: string): boolean;
  bindSession(id: string, sessionId: string, scope: string): void;
  finish(id: string, outcome: JobOutcome, output: string): boolean;
  recover(): void;
  /** A disconnected executor can leave its own session recoverable without stopping other workers. */
  interrupt?(id: string): boolean;
  requeue(id: string): boolean;
  pendingDeliveries(): readonly Job[];
  /** While awaiting delivery, keep the first assessment of each role across restarts. */
  saveReview?(id: string, review: JobReview): Job;
  saveReport?(id: string, report: JobReport): Job;
  /** Create or retrieve the one follow-up job for an undelivered original job. */
  enqueueRetry?(id: string, workerId: string, goal: string, expectedId?: string): Job;
  acknowledge(id: string): void;
}

export type MemoryScope = "pa" | "shadow" | `worker:${string}`;

export const memoryFileLimit = 4_000;
export const memoryScopeLimit = 12_000;

export interface MemoryRevision {
  readonly revision: number;
  readonly updatedAt: number;
  readonly content: string;
  readonly restoredFrom: number | null;
}

export interface MemoryFile extends MemoryRevision {
  readonly scope: MemoryScope;
  readonly path: string;
}

export interface MemoryFileEdit {
  readonly scope: MemoryScope;
  readonly path: string;
  readonly content: string;
  /** Zero for a new file. */
  readonly baseRevision: number;
}

export interface MemoryFiles {
  /** Read one current revision, including an on-demand note or source. */
  get?(scope: MemoryScope, path: string): MemoryFile | undefined;
  current(scope: MemoryScope, view?: "resident"): readonly MemoryFile[];
  list(scope: MemoryScope): readonly (MemoryFile & { readonly history: readonly MemoryRevision[] })[];
  save(input: unknown): void;
  /** Atomically compare and write all revisions, or reject the entire batch. */
  saveBatch?(changes: readonly MemoryFileEdit[]): void;
}

export interface MemoryStore {
  /** Local role home, when provided by a file-backed host. */
  roleDirectory?(scope: MemoryScope): string;
  readonly files?: MemoryFiles;
  set(key: string, value: string): void;
  list(): readonly { readonly key: string; readonly value: string; readonly updatedAt: number }[];
  forget(key: string): boolean;
}

export interface ConversationStore {
  get(scope: string): string | undefined;
  set(scope: string, sessionId: string): void;
  clear(scope: string): void;
}

export interface JobExecutor {
  readonly mesh?: MeshPort;
  /** Only executors offering isolated read-only execution may opt in. */
  webhookWorkers?(): readonly string[];
  /** Independent sessions that can run at once. Omission preserves serial execution. */
  readonly concurrency?: number;
  readonly workers?: readonly { id: string; name: string; instructions: string; runtime: string; capabilities?: readonly string[]; memoryReview?: boolean; taskOnly?: boolean }[] | undefined;
  readonly defaultWorker?: string;
  /** Check an explicit override against this member's runtime and capability policy. */
  validateRuntime?(workerId: string, runtime: string): void;
  /** Resolve the host's default or a user-selected directory before committing a new session. */
  resolveCwd?(workerId: string, runtimeOverride?: string, requested?: string): string | undefined;
  /** Validate against the currently installed Worker and its session scope. */
  canContinue?(job: Job): boolean;
  /** Check that an isolated result is eligible for a fresh thread on the same Worker. */
  canFollowUp?(job: Job, history: () => readonly TraceEvent[]): boolean;
  validateResume?(job: Job): void;
  /** Propagate a committed cancellation, including a previously interrupted job. */
  cancel?(job: Job): void;
  readonly id?: string;
  execute(
    job: Job,
    signal: AbortSignal,
    bindSession: (sessionId: string, scope?: string, runtime?: string) => TraceContext,
  ): Promise<string>;
}

export const jobExecutorKey = createServiceKey<JobExecutor>("pasa.jobs.executor");
export const jobStoreKey = createServiceKey<JobStore>("pasa.jobs.store");
export const memoryStoreKey = createServiceKey<MemoryStore>("pasa.memory");
export const conversationStoreKey = createServiceKey<ConversationStore>("pasa.conversations");

/** Durable state for one asynchronous verification and its reply. */
export interface Check {
  readonly id: string;
  readonly traceId: string;
  readonly sessionId: string;
  readonly question: string;
  readonly key: string;
  readonly createdAt: number;
  readonly status: "pending" | "ready" | "sent" | "cancelled";
  readonly reply: string | null;
}

export interface CheckStore {
  create(request: Pick<Check, "traceId" | "sessionId" | "question" | "key">): Check;
  get(id: string): Check | undefined;
  list(): readonly Check[];
  ready(id: string, reply: string): void;
  sent(id: string): void;
  cancel(id: string): boolean;
}

export const checkStoreKey = createServiceKey<CheckStore>("pasa.shadow.checks");
