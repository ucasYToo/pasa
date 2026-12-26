import { createServiceKey, defineEvent } from "./plugin.js";
import type { Job } from "./state.js";
import type { TraceEvent, Usage } from "./trace.js";

export interface ExternalSession {
  readonly runtime: string;
  readonly machine: string;
  readonly sessionId: string;
  /** One launch of this session. A resumed session can have a new instance. */
  readonly instanceId: string;
  readonly workspace: string;
  /** Only a redacted summary from the provider, or null when unavailable. */
  readonly summary: string | null;
  readonly status: "running" | "waiting-input" | "completed" | "error" | "unknown";
  readonly updatedAt: number;
}

/** One normalized hook/structured event, with a monotonic cursor across instances. */
export interface SessionObservation extends ExternalSession {
  readonly eventId: string;
  readonly sequence: number;
  readonly kind: "session.start" | "session.end" | "turn.start" | "turn.stop" | "state";
  /** The provider verifies launch provenance. Missing evidence is always unknown. */
  readonly origin: "external" | "worker" | "pa" | "unknown";
  readonly jobId?: string;
  readonly toolName?: string;
  readonly modelCall?: boolean;
  readonly usage?: Usage;
}

export interface ExternalSessionEvent extends SessionObservation {
  readonly trace: TraceEvent;
}

type Unsubscribe = () => void | Promise<void>;

export interface ObservationProvider {
  /** Dynamic providers validate each event against the live runtime registration. */
  authorized?(event: SessionObservation): boolean;
  history?(): readonly ExternalSession[];
  /** Report loss of contact as unknown. The subscription grants no control over sessions. */
  subscribe(
    workspaces: readonly string[],
    receive: (event: SessionObservation) => Promise<void>,
  ): Unsubscribe | Promise<Unsubscribe>;
}

interface ManagedActivity {
  readonly origin: "pasa";
  readonly access: "managed";
  readonly jobId: string;
  readonly summary: string;
  readonly status: Job["status"];
  readonly updatedAt: number;
}

export type Activity = ManagedActivity | (ExternalSession & {
  readonly origin: "external";
  readonly access: "observe";
});

export interface ActivityView {
  list(): readonly Activity[];
}

export const observationProviderKey = createServiceKey<ObservationProvider>("pasa.observation.provider");
export const activityViewKey = createServiceKey<ActivityView>("pasa.activity");
export const externalSessionEvent = defineEvent<ExternalSessionEvent>("pasa.session.external", 1);

/** Explicitly enabled local transcript. Text never rides the public trace bus. */
export interface LocalStep {
  id: string;
  at: number;
  kind: string;
  traceId: string;
  role?: "user" | "assistant";
  text?: string;
  tool?: string;
  detail?: string;
}

export interface LocalRegistration {
  runtime: string;
  workspace: string;
  command: string[];
}

export interface LocalJournal {
  persistent: boolean;
  registrations(): LocalRegistration[];
  register(source: LocalRegistration): void;
  forget(runtime: string): void;
  append(session: ExternalSession, step: LocalStep): void;
  sessions(): ExternalSession[];
  read(runtime: string, sessionId: string, root: string): LocalStep[];
}
export const localJournalKey = createServiceKey<LocalJournal>("pasa.local.journal");
