import { runtimeSelection, type RuntimeModelCatalog, type RuntimeModelSupport } from "@pasa/types";
import { AppServer } from "./app-server.js";

// The app-server advertises effort IDs per model. They are extensible strings, not a fixed enum.
export const codexModels: RuntimeModelSupport = {
  validate({ model, effort }) {
    if ((model && !/^[\w][\w./:@+-]*$/.test(model)) || (effort && !/^[\w][\w.-]*$/.test(effort))) {
      throw new TypeError("请检查 Codex 模型和推理强度");
    }
  },
  async list(config = {}) {
    const { command = "codex", cwd = process.cwd() } = config as { command?: string; cwd?: string };
    const defaults = codexSelection(config);
    const server = new AppServer(command, cwd);
    const models: RuntimeModelCatalog["models"][number][] = [];
    let defaultModel = defaults.model;
    try {
      await server.initialize();
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await server.request("model/list", { limit: 100, cursor });
        if (!Array.isArray(page.data)) throw new Error("Invalid Codex model catalogue");
        for (const m of page.data) {
          if (m.hidden || !m.model) continue;
          if (m.isDefault) defaultModel ??= m.model;
          const defaultEffort = (m.model === defaultModel && defaults.effort) || m.defaultReasoningEffort;
          models.push({
            id: m.model, ...(m.displayName && { label: m.displayName }),
            efforts: (m.supportedReasoningEfforts ?? []).map(e => e.reasoningEffort),
            ...(defaultEffort && { defaultEffort }),
          });
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor && seen.has(cursor)) throw new Error("Repeated Codex model page");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return { models, ...(defaultModel && { defaultModel }) };
    } finally {
      await server.close();
    }
  },
};

export function codexSelection(options: unknown = {}) {
  const selection = runtimeSelection(options);
  codexModels.validate(selection);
  return selection;
}
