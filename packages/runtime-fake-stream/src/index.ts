import { fakeDecision } from "@pasa/testkit/fake-pa";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  definePlugin,
  runtimeProviderKey,
  type RuntimeEvent,
  type RuntimeSession,
  type RuntimeTurn,
} from "@pasa/types";

// The optional offline preview acknowledges only an exact simulated stream.
// It cannot establish whether a real-world goal was met.
function preview(turn: RuntimeTurn): RuntimeEvent | undefined {
  if (!turn.trace || !("actor" in turn.trace) || !turn.text.startsWith("{")) return;
  const { actor } = turn.trace;
  if (actor !== "pa" && actor !== "shadow") return;
  const { goal, workerResult } = JSON.parse(turn.text);
  if (actor === "shadow" && !goal) return { type: "completed", structuredReply: { note: "" } };
  if (typeof goal !== "string" || workerResult !== "stream: " + goal.toUpperCase()) return;
  const text = /\p{Script=Han}/u.test(goal) ? "这是模拟 Worker 的流式回显，未执行真实任务。"
    : "The simulated Worker returned a streamed echo. No real work was performed.";
  return { type: "completed", structuredReply: { outcome: "unknown", text } };
}

const example = (goal: string) => /\p{Script=Han}/u.test(goal)
  ? "这是模拟咨询，未执行真实任务。" : "Simulated consultation. No real work was performed.";

class StreamSession implements RuntimeSession {
  private readonly closed = new AbortController();
  private turn: AbortController | undefined;

  constructor(
    readonly id: string,
    private readonly delayMs: number,
    private readonly demo: boolean,
    private readonly onClose: () => void,
  ) {}

  async *send(turn: RuntimeTurn, signal?: AbortSignal): AsyncIterable<RuntimeEvent> {
    if (this.closed.signal.aborted) throw new Error("Session is closed");
    if (this.turn) throw new Error("Session already has an active turn");
    this.turn = new AbortController();
    const signals = [this.turn.signal, this.closed.signal];
    if (signal) signals.push(signal);
    const stop = AbortSignal.any(signals);

    try {
      if (!stop.aborted) {
        // Preserve the slow consultation path without streaming the Mesh envelope.
        const decision = fakeDecision(turn, (goal, draft) => draft ? undefined : example(goal))
          ?? (this.demo && preview(turn));
        const answer = decision && decision.type === "completed" && decision.finalAnswer;
        if (decision && !answer) return yield decision;
        yield { type: "text", text: "stream: " };
        try {
          await delay(this.delayMs, undefined, { signal: stop });
        } catch (cause) {
          if (!stop.aborted) throw cause;
        }
        if (!stop.aborted) yield { type: "text", text: answer || turn.text.toUpperCase() };
      }
      yield { type: stop.aborted ? "interrupted" : "completed" };
    } finally {
      this.turn = undefined;
    }
  }

  async interrupt(): Promise<void> {
    this.turn?.abort();
  }

  async close(): Promise<void> {
    if (this.closed.signal.aborted) return;
    this.closed.abort();
    this.onClose();
  }
}

export const streamRuntimePlugin = definePlugin({
  manifest: {
    id: "runtime-fake-stream",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    provides: { [runtimeProviderKey]: "1.0.0" },
  },
  schema: {
    parse(input) {
      if (input === undefined) return { delayMs: 5, demo: false };
      if (input === null || typeof input !== "object" || Array.isArray(input)) {
        throw new TypeError("Configuration must be an object");
      }
      const fields = Object.keys(input);
      if (fields.some((key) => key !== "delayMs" && key !== "demo")) throw new TypeError("Unknown stream configuration field");
      const demo = "demo" in input ? input.demo : false;
      if (typeof demo !== "boolean") throw new TypeError("Expected a demo flag");
      const delayMs = "delayMs" in input ? input.delayMs : 5;
      if (typeof delayMs !== "number" || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60_000) {
        throw new TypeError("delayMs must be an integer between 0 and 60000");
      }
      return { delayMs, demo };
    },
  },
  setup(context, { delayMs, demo }) {
    const sessions = new Map<string, StreamSession | undefined>();
    let stopped = false;

    function open(id: string): RuntimeSession {
      if (stopped) throw new Error("Stream runtime has stopped");
      const session = new StreamSession(id, delayMs, demo, () => sessions.set(id, undefined));
      sessions.set(id, session);
      return session;
    }

    context.onDispose(async () => {
      stopped = true;
      await Promise.all([...sessions.values()].map((session) => session?.close()));
      sessions.clear();
    });

    context.provide(runtimeProviderKey, {
      id: "fake-stream",
      async detect() {
        return stopped ? null : { interrupt: true, resume: true };
      },
      async open() {
        return open(randomUUID());
      },
      async resume(id) {
        if (!sessions.has(id)) throw new Error("Unknown session");
        if (sessions.get(id)) throw new Error("Session is already open");
        return open(id);
      },
    });
  },
});
