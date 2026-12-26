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

class StreamSession implements RuntimeSession {
  private readonly closed = new AbortController();
  private turn: AbortController | undefined;

  constructor(
    readonly id: string,
    private readonly delayMs: number,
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
        const decision = fakeDecision(turn);
        if (decision) return yield decision;
        yield { type: "text", text: "stream: " };
        try {
          await delay(this.delayMs, undefined, { signal: stop });
        } catch (cause) {
          if (!stop.aborted) throw cause;
        }
        if (!stop.aborted) yield { type: "text", text: turn.text.toUpperCase() };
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
      if (input === undefined) return { delayMs: 5 };
      if (input === null || typeof input !== "object" || Array.isArray(input)) {
        throw new TypeError("Configuration must be an object");
      }
      const fields = Object.keys(input);
      if (fields.some((key) => key !== "delayMs")) throw new TypeError("Unknown stream configuration field");
      const delayMs = "delayMs" in input ? input.delayMs : 5;
      if (typeof delayMs !== "number" || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60_000) {
        throw new TypeError("delayMs must be an integer between 0 and 60000");
      }
      return { delayMs };
    },
  },
  setup(context, { delayMs }) {
    const sessions = new Map<string, StreamSession | undefined>();
    let stopped = false;

    function open(id: string): RuntimeSession {
      if (stopped) throw new Error("Stream runtime has stopped");
      const session = new StreamSession(id, delayMs, () => sessions.set(id, undefined));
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
