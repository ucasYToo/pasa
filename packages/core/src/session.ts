import { randomUUID } from "node:crypto";
import {
  createServiceKey,
  defineEvent,
  definePlugin,
  RuntimeUnavailableError,
  runtimeProviderKey,
  runtimeSelection,
  type RuntimeSelection,
  type RuntimeEvent,
  type TraceContext,
  type TurnInspector,
  type TurnOutcome,
} from "@pasa/types";

export interface SessionOptions extends RuntimeSelection {
  readonly cwd?: string;
  readonly workspaceWrite?: boolean;
  readonly inspector?: TurnInspector;
  readonly keepAlive?: boolean;
  readonly ephemeral?: boolean;
  readonly residentRole?: "pa" | "shadow";
  readonly tools?: "none";
  readonly resumeId?: string;
  readonly instructions?: string;
  readonly onOpen?: (id: string) => TraceContext | void;
}

export interface SessionService {
  /** Scoped to this host. Never forward the observer to a process, provider or event stream. */
  inspector?: TurnInspector;
  releaseMain?(role?: "pa" | "shadow"): Promise<void>;
  mainProcess?(role?: "pa" | "shadow"): { pid: number; sessionId: string } | undefined;
  readonly runtimeId: string | null;
  readonly cwd?: string;
  readonly instructionScope?: "session" | "turn";
  readonly resumeScope: string | undefined;
  resumeScopeFor?(cwd: string): string;
  runTurn(text: string, signal?: AbortSignal, options?: SessionOptions): Promise<readonly RuntimeEvent[]>;
}

export function completedText(events: readonly RuntimeEvent[]): string {
  const final = events.at(-1);
  if (final?.type !== "completed") throw new Error("Turn did not complete");
  if (final.finalAnswer !== undefined) return final.finalAnswer;
  return events.map((event) => event.type === "text" ? event.text : "").join("");
}

export const sessionServiceKey = createServiceKey<SessionService>("pasa.session");

export const sessionEvent = defineEvent<{
  readonly turnId: string;
  readonly trace?: TraceContext;
  readonly event: RuntimeEvent;
}>("pasa.session.event", 1);

export const corePlugin = definePlugin({
  manifest: {
    id: "core",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    requires: { services: { [runtimeProviderKey]: "^1.0.0" } },
    provides: { [sessionServiceKey]: "1.1.0" },
  },
  async setup(context) {
    const runtime = context.get(runtimeProviderKey);
    if (!await runtime.detect()) throw new Error("Configured runtime is unavailable");

    const shutdown = new AbortController();
    const active = new Set<Promise<readonly RuntimeEvent[]>>();
    context.onDispose(async () => {
      shutdown.abort();
      await Promise.allSettled(active);
    });

    async function run(text: string, signal: AbortSignal, options: SessionOptions): Promise<readonly RuntimeEvent[]> {
      const inspect = options.inspector ?? service.inspector;
      if (options.ephemeral && (options.keepAlive || options.resumeId !== undefined)) {
        throw new TypeError("An ephemeral turn cannot resume or keep a session alive");
      }
      if (options.workspaceWrite && (options.residentRole || options.keepAlive || options.ephemeral || options.tools)) {
        throw new TypeError("Workspace writes require a regular Worker session");
      }
      if (options.resumeId && !runtime.resume) throw new Error("Runtime cannot resume sessions");
      const settings = options.instructions || options.tools || options.model || options.effort || options.cwd || options.workspaceWrite || options.ephemeral !== undefined ? {
        ...runtimeSelection(options),
        ...(options.cwd && { cwd: options.cwd }),
        ...(options.workspaceWrite === true && { workspaceWrite: true }),
        ...(options.ephemeral !== undefined && { ephemeral: options.ephemeral }),
        ...(options.keepAlive && runtime.releaseMain && { keepAlive: true, residentRole: options.residentRole ?? "pa" }),
        ...(options.instructions && { instructions: options.instructions }),
        ...(options.tools && { tools: options.tools }),
      } : undefined;
      const session = options.resumeId
        ? await runtime.resume!(options.resumeId, settings)
        : await runtime.open(settings);
      let finish: ReturnType<TurnInspector>;
      let status: TurnOutcome = "failed";
      const events: RuntimeEvent[] = [];
      try {
        signal.throwIfAborted();
        const trace = options.onOpen?.(session.id);
        const turn = { id: randomUUID(), text, ...(trace && { trace }) };
        if (inspect && trace) {
          const actor = options.residentRole ?? ("actor" in trace ? trace.actor : undefined);
          if (actor === "pa" || actor === "shadow" || actor === "worker") {
            try {
              finish = inspect({
                id: turn.id, actor, sessionId: session.id, traceId: trace.traceId, spanId: trace.spanId,
                ...(trace.jobId && { jobId: trace.jobId }), runtime: runtime.id ?? null,
                resume: !!options.resumeId, tools: settings?.tools ?? "runtime",
                ...runtimeSelection(session.selection ?? options),
                ...(options.resumeId && options.resumeId !== session.id && { historyBranch: true }),
                instructions: session.effectiveInstructions ?? settings?.instructions ?? "", input: text,
              });
            } catch { /* A diagnostic observer cannot prevent the turn. */ }
          }
        }
        for await (const event of session.send(turn, signal)) {
          signal.throwIfAborted();
          events.push(event);
          // The PA decodes its final response before any of its text becomes visible.
          if (options.instructions && event.type === "text") continue;
          const visible: RuntimeEvent = event.type === "completed" ? { type: "completed" } : event;
          await context.emit(sessionEvent, { turnId: turn.id, event: visible, ...(trace && { trace }) });
        }
        const last = events.at(-1);
        if (last?.type === "completed" || last?.type === "interrupted") status = last.type;
        return events;
      } catch (error) {
        if (signal.aborted || error instanceof RuntimeUnavailableError) status = "interrupted";
        throw error;
      } finally {
        if (finish) {
          // Only expose the accepted runtime final, never reasoning, tools or failed partials.
          const last = events.at(-1);
          try {
            const output = status !== "completed" ? "" :
              last?.type === "completed" && last.structuredReply !== undefined
                ? JSON.stringify(last.structuredReply) : completedText(events);
            finish(status, output);
          } catch { /* Debug output must not affect normal delivery. */ }
        }
        try {
          await session.close();
        } catch {
          // A release error must not replace the recorded turn outcome.
          console.warn("Failed to close runtime session");
        }
      }
    }

    const service: SessionService = {
      runtimeId: runtime.id ?? null,
      ...(runtime.cwd && { cwd: runtime.cwd }),
      instructionScope: runtime.instructionScope ?? (runtime.releaseMain ? "session" : "turn"),
      ...(runtime.releaseMain && { releaseMain: (role) => runtime.releaseMain!(role) }),
      ...(runtime.mainProcess && { mainProcess: (role) => runtime.mainProcess!(role) }),
      resumeScope: runtime.resumeScope,
      ...(runtime.resumeScopeFor && { resumeScopeFor: runtime.resumeScopeFor.bind(runtime) }),
      async runTurn(text, signal, options = {}) {
        const turnSignal = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
        turnSignal.throwIfAborted();
        const pending = run(text, turnSignal, options);
        active.add(pending);
        try {
          return await pending;
        } finally {
          active.delete(pending);
        }
      },
    };
    context.provide(sessionServiceKey, service);
  },
});
