import { randomUUID } from "node:crypto";
import { toolMetadata, type LocalStep, type SessionObservation, type Usage } from "@pasa/types";
import { hooks } from "./transport.js";

const kinds = {
  ...hooks,
  PreToolUse: ["state", "running"], PostToolUse: ["state", "running"], PostToolUseFailure: ["state", "running"],
  ModelStart: ["state", "running"], ModelEnd: ["state", "running"],
  PreModelRequest: ["state", "running"], PostModelRequest: ["state", "running"],
} as const;

function counters(raw: unknown): Usage {
  const usage: Record<string, number> = {};
  if (raw && typeof raw === "object") {
    for (const key of ["inputTokens", "outputTokens", "cachedInputTokens"]) {
      const value = (raw as Record<string, unknown>)[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) usage[key] = value;
    }
  }
  return usage;
}

export type HookStep = Omit<LocalStep, "traceId">;
type Last = { instanceId: string; last: string; seen: Set<string> };

// Stop is a turn boundary. SessionEnd closes the lifetime.
export function normalizer(runtime: string) {
  const sessions = new Map<string, Last>();
  return (packet: Record<string, unknown>, workspace: string, sequence: number) => {
    const { sessionId, event, turn, call, text, model } = packet;
    if (typeof sessionId !== "string" || !/^[\w.:-]{1,200}$/.test(sessionId)
      || typeof event !== "string" || !Object.hasOwn(kinds, event)) return;
    const [kind, status] = kinds[event as keyof typeof kinds];
    let last = sessions.get(sessionId);
    if (last?.last === "session.end" && kind === "session.end") return;
    if (last?.last === "session.start" && kind === "session.start") return;
    if (!last || last.last === "session.end" || kind === "session.start") {
      last = { instanceId: randomUUID(), last: "", seen: new Set() };
      sessions.set(sessionId, last);
    }
    const key = kind === "state" ? call : turn;
    if (typeof key === "string" && key) {
      const identity = JSON.stringify([event, turn, key]);
      if (last.seen.has(identity)) return;
      last.seen.add(identity);
    } else if (kind === "turn.stop" && last.last === kind) return;
    last.last = kind;
    const modelCall = event.includes("Model");
    const usage = modelCall ? counters(packet.usage) : {};
    const { toolName } = event.includes("Tool") ? toolMetadata(packet.tool) : {};
    const detail = [
      typeof model === "string" && /^[\w.:/-]{1,100}$/.test(model) && model,
      usage.inputTokens !== undefined && "↑ " + usage.inputTokens,
      usage.outputTokens !== undefined && "↓ " + usage.outputTokens,
      usage.cachedInputTokens !== undefined && "cache " + usage.cachedInputTokens,
      packet.failed === true && "×",
    ].filter(Boolean).join(" · ");
    const id = randomUUID(), at = Date.now();
    const observation: SessionObservation = {
      workspace, sessionId, kind, status, summary: null, runtime, machine: "local", origin: "external",
      instanceId: last.instanceId, eventId: id, sequence, updatedAt: at,
      ...(toolName && { toolName }), ...(modelCall && { modelCall, usage }),
    };
    const role = event === "UserPromptSubmit" ? "user" : event === "Stop" ? "assistant" : undefined;
    const step: HookStep = {
      id, at, kind: event, ...(role && { role }), ...(role && typeof text === "string" && { text }),
      ...(toolName && { tool: toolName }), ...(detail && { detail }),
    };
    return { observation, step };
  };
}
