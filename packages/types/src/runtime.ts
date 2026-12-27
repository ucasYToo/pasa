import { createServiceKey, type PasaPlugin } from "./plugin.js";
import type { TraceContext, Usage } from "./trace.js";

/** The worker lost its connection and cannot tell how far the turn progressed. */
export class RuntimeUnavailableError extends Error {}
/** A conflicting writer prevented opening a session before a turn was submitted. */
export class RuntimeBusyError extends Error {}

/** Omitted fields leave the choice to the runtime. Identifiers are opaque to Core. */
export interface RuntimeSelection {
  readonly model?: string;
  readonly effort?: string;
}

/** Project only the public options. Never forward the caller's entire config to a session. */
export function runtimeSelection(value: unknown, parent?: RuntimeSelection): RuntimeSelection {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("请检查模型设置");
  const { model, effort } = value as RuntimeSelection;
  for (const field of [model, effort]) {
    if (field !== undefined && (typeof field !== "string" || !field.trim() || field !== field.trim()
        || field.length > 256 || /[\u0000-\u001f\u007f]/.test(field))) {
      throw new TypeError("模型和推理强度需要有效的标识符");
    }
  }
  // An explicit model starts with its own defaults, never the parent model’s effort.
  const selected = model ?? parent?.model;
  const strength = effort ?? (model ? undefined : parent?.effort);
  return { ...(selected && { model: selected }), ...(strength && { effort: strength }) };
}

export interface RuntimeModelCatalog {
  readonly models: readonly {
    id: string;
    label?: string;
    efforts?: readonly string[];
    defaultEffort?: string;
  }[];
  readonly defaultModel?: string;
  readonly efforts?: readonly string[];
  readonly custom?: boolean;
  /** The plugin could only provide its bundled options. */
  readonly fallback?: boolean;
}

/** Available before a user has even chosen or started the runtime. */
export interface RuntimeModelSupport {
  list(config?: unknown): Promise<RuntimeModelCatalog>;
  validate(selection: RuntimeSelection): void;
}

/** Project conventions, relative to a single agent's own working directory. */
export interface RuntimeWorkspaceLayout {
  /** Startup file name. The host can also inject its contents for tool-free sessions. */
  readonly entry: string;
  /** Supported project skill directories, in preference order. */
  readonly skillRoots: readonly string[];
  /** Whether the managed adapter permits native discovery, independent of host injection. */
  readonly discovery?: "native" | "disabled";
  /** Adapter-specific instruction parameter name, for human-readable documentation. */
  readonly instructionField?: string;
}

export function withRuntimeModels(plugin: PasaPlugin, models: RuntimeModelSupport, workspace?: RuntimeWorkspaceLayout) {
  return { ...plugin, models, ...(workspace && { workspace }) };
}

/** Syntax only. The executor plugin is responsible for supported runtimes. */
export function isWorkerRuntimeOverride(value: unknown): value is string {
  return typeof value === "string" && value !== "inherit" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

export interface RuntimeCapabilities {
  readonly interrupt: boolean;
  readonly resume: boolean;
}

export interface RuntimeTurn {
  readonly id: string;
  readonly text: string;
  readonly trace?: TraceContext;
}

/** Opt-in inspection at the host/adapter boundary. Never part of event-bus payloads. */
export interface TurnInput extends RuntimeSelection {
  readonly id: string;
  readonly actor: "pa" | "shadow" | "worker";
  readonly sessionId: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly jobId?: string;
  readonly runtime: string | null;
  readonly resume: boolean;
  readonly historyBranch?: true;
  readonly tools: "none" | "runtime";
  readonly instructions: string;
  readonly input: string;
}

export type TurnOutcome = "completed" | "interrupted" | "failed";
export type TurnInspector = (turn: TurnInput) => ((status: TurnOutcome, output: string) => void) | undefined;

export interface DebugTurn extends TurnInput {
  readonly at: number;
  readonly status: "running" | TurnOutcome;
  readonly output: string;
  readonly durationMs?: number;
  readonly redacted?: true;
}

/** Debug bodies are accessed separately from ordinary trace replay, one runtime turn at a time. */
export interface DebugStore {
  readonly enabled: boolean;
  readonly persistent: boolean;
  setEnabled(enabled: boolean): void;
  readonly inspect: TurnInspector;
  read(traceId: string, spanId: string): DebugTurn | undefined;
}

export const debugStoreKey = createServiceKey<DebugStore>("pasa.debug.store");

export type RuntimeEvent =
  | { readonly type: "usage"; readonly usage: Usage }
  | { readonly type: "tool"; readonly id: string; readonly toolName?: string; readonly phase: "started" | "completed" | "failed" }
  | { readonly type: "text"; readonly text: string }
  /** Only verified final assistant output belongs on a successful terminal event. */
  | { readonly type: "completed"; readonly finalAnswer?: string; readonly structuredReply?: unknown }
  | { readonly type: "interrupted" };

export interface RuntimeSession {
  readonly id: string;
  /** Requested options after applying plugin defaults, not a provider usage assertion. */
  readonly selection?: RuntimeSelection;
  /** If the adapter adds its own instructions, expose the actual host-supplied combination. */
  readonly effectiveInstructions?: string | undefined;
  send(turn: RuntimeTurn, signal?: AbortSignal): AsyncIterable<RuntimeEvent>;
  interrupt?(): Promise<void>;
  close(): Promise<void>;
}

export interface RuntimeSessionOptions extends RuntimeSelection {
  /** Resolved host workspace for this session when it differs from the provider default. */
  readonly cwd?: string;
  /** Explicitly allow a Worker to write in its runtime workspace. */
  readonly workspaceWrite?: boolean;
  /** The host will resume this foreground session between turns. */
  readonly keepAlive?: boolean;
  /** A fresh, single-use session. Avoid local history where supported by the adapter. */
  readonly ephemeral?: boolean;
  readonly residentRole?: "pa" | "shadow";
  readonly instructions?: string;
  /** Request a direct response without tools, to the extent supported by the runtime. */
  readonly tools?: "none";
}

export interface RuntimeProvider {
  readonly id?: string;
  /** Active convention, which may differ from the pre-launch plugin defaults. */
  readonly workspace?: RuntimeWorkspaceLayout;
  /** Default host workspace. A provider exposing this also accepts session-specific cwd. */
  readonly cwd?: string;
  /** Set only when session IDs can be resumed across process restarts. */
  readonly resumeScope?: string;
  /** Scope a per-session workspace independently of the launcher's default directory. */
  resumeScopeFor?(cwd: string): string;
  /** Set to "session" when changing system instructions on resume is unreliable. */
  readonly instructionScope?: "session" | "turn";
  detect(): Promise<RuntimeCapabilities | null>;
  open(options?: RuntimeSessionOptions): Promise<RuntimeSession>;
  resume?(sessionId: string, options?: RuntimeSessionOptions): Promise<RuntimeSession>;
  releaseMain?(role?: "pa" | "shadow"): Promise<void>;
  mainProcess?(role?: "pa" | "shadow"): { pid: number; sessionId: string } | undefined;
}

export const runtimeProviderKey = createServiceKey<RuntimeProvider>("pasa.runtime");
