import { corePlugin, sessionEvent, sessionServiceKey, type SessionService } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { runtimeCatalog } from "@pasa/executor-workers";
import { createServiceKey, definePlugin } from "@pasa/types";

export const shadowSessionKey = createServiceKey<SessionService>("pasa.shadow.session");

// Instantiate just the provider and its session service. The inbox, queue,
// memory, trace and owner remain in the parent instance.
export const shadowRuntimePlugin = definePlugin({
  manifest: {
    id: "shadow-runtime", version: "0.1.0", apiVersion: "^1.0.0",
    provides: { [shadowSessionKey]: "1.1.0" },
  },
  schema: {
    parse(input: unknown) {
      if (!input || typeof input !== "object" || !("runtime" in input) || !("cwd" in input)
          || typeof input.cwd !== "string" || typeof input.runtime !== "string" || !Object.hasOwn(runtimeCatalog, input.runtime)
          || Object.keys(input).length !== 2) throw new TypeError("请检查影子运行时和工作目录");
      const runtime = runtimeCatalog[input.runtime as keyof typeof runtimeCatalog];
      const config = { ...(input.runtime === "deepseek" && { provider: "deepseek-account" }), ...(input.cwd && { cwd: input.cwd }) };
      runtime.prepare(config);
      return { runtime, config };
    },
  },
  async setup(ctx, { runtime, config }) {
    const forward = definePlugin({
      manifest: { id: "shadow-events", version: "0.1.0", apiVersion: "^1.0.0" },
      setup(child) { child.on(sessionEvent, event => ctx.emit(sessionEvent, event)); },
    });
    const child = new Kernel([runtime, corePlugin, forward]);
    ctx.onDispose(() => child.stop());
    await child.start({ schemaVersion: 1, plugins: [
      { id: runtime.manifest.id, config }, { id: "core" }, { id: "shadow-events" },
    ] });
    ctx.provide(shadowSessionKey, child.get(sessionServiceKey));
  },
});
