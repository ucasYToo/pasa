// @ts-check
import { sessionEvent, sessionServiceKey } from "@pasa/core";
import { createServiceKey, defineEvent, definePlugin } from "@pasa/types";

/** @type {import("@pasa/types").ServiceKey<{ read(): number }>} */
export const counterKey = createServiceKey("example.completed-turns");

/** @type {import("@pasa/types").EventKey<{ completed: number }>} */
export const milestone = defineEvent("example.turn-milestone", 1);

export const counterPlugin = definePlugin({
  manifest: {
    id: "example-counter",
    version: "1.0.0",
    apiVersion: "^1.0.0",
    requires: { services: { [sessionServiceKey]: "^1.0.0" } },
    provides: { [counterKey]: "1.0.0" },
  },
  schema: {
    parse(input = { every: 2 }) {
      if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).some(key => key !== "every") || !("every" in input)
          || typeof input.every !== "number" || !Number.isSafeInteger(input.every) || input.every < 1) {
        throw new TypeError("Expected { every: positive integer }");
      }
      return { every: input.every };
    },
  },
  setup(ctx, { every }) {
    // One counter per activation, even if several Kernels import this module.
    let completed = 0;
    let closed = false;
    ctx.onDispose(() => { closed = true; });
    ctx.provide(counterKey, {
      read() {
        if (closed) throw new Error("Counter is closed");
        return completed;
      },
    });
    ctx.on(sessionEvent, async ({ event }) => {
      if (event.type !== "completed") return;
      completed++;
      if (completed % every === 0) await ctx.emit(milestone, { completed });
    });
  },
});

/** @param {(line: string) => void} write */
export function createReporter(write) {
  return definePlugin({
    manifest: {
      id: "example-reporter",
      version: "1.0.0",
      apiVersion: "^1.0.0",
      requires: { services: { [counterKey]: "^1.0.0" } },
    },
    setup(ctx) {
      const counter = ctx.get(counterKey);
      ctx.on(milestone, ({ completed }) => { write(`Milestone: ${completed}`); });
      // The upstream service is still available when its consumer shuts down.
      ctx.onDispose(() => { write(`Final total: ${counter.read()}`); });
    },
  });
}
