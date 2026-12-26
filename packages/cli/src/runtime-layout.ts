import { runtimeCatalog } from "@pasa/executor-workers";
import type { RuntimeProvider, RuntimeWorkspaceLayout } from "@pasa/types";

function segment(part: string) {
  return /^\.?[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*$/u.test(part) && !/^\.(git|hg|svn)$/i.test(part);
}

/** An active provider can refine its default layout. Inspecting a different
 * runtime uses its static plugin declaration and never starts a session. */
export function runtimeLayout(id: string, provider?: Pick<RuntimeProvider, "id" | "workspace">): Required<RuntimeWorkspaceLayout> {
  const active = (provider?.id ?? "custom") === id ? provider?.workspace : undefined;
  const plugin = Object.hasOwn(runtimeCatalog, id) ? runtimeCatalog[id as keyof typeof runtimeCatalog] : undefined;
  const { entry = "AGENTS.md", skillRoots = [], discovery = "disabled", instructionField = "instructions" } =
    active ?? plugin?.workspace ?? {};
  if (typeof entry !== "string" || !segment(entry) || /^SOUL\.md$/i.test(entry)
      || !Array.isArray(skillRoots) || skillRoots.some(root => typeof root !== "string" || !root.split("/").every(segment))
      || !["native", "disabled"].includes(discovery) || typeof instructionField !== "string" || !segment(instructionField)) {
    throw new TypeError("Invalid runtime workspace layout / 运行时工作区布局无效");
  }
  return { entry, skillRoots: [...new Set(skillRoots)], discovery, instructionField };
}
