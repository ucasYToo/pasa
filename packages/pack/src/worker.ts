import type { JobExecutor } from "@pasa/types";
import { digest } from "./inbox.js";
import type { Grant, Target } from "./store.js";
import { check } from "./wire.js";

export const maxTargets = 100;
export const workerName = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 128 && !!value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value);

// Read only the local executor, never the sender's Mesh-augmented roster.
export class LocalWorkers {
  constructor(private local: JobExecutor, private inherited?: string) {}

  list() {
    return (this.local.workers ?? []).filter(w => !w.taskOnly && w.runtime !== "pack" &&
      /^[a-zA-Z0-9._-]+$/.test(w.id) && !w.id.startsWith("pack.") && workerName(w.name)).map(w => ({
      id: w.id, name: w.name, runtime: w.runtime === "inherit" ? this.inherited ?? w.runtime : w.runtime,
      ...(w.capabilities?.includes("workspace.write") && { workspaceWrite: true }),
    }));
  }

  target(id: unknown): Target {
    const member = this.list().find(w => w.id === id);
    check(member, "unavailable");
    const cwd = this.local.resolveCwd?.(member.id);
    const capabilities = this.local.workers?.find(w => w.id === id)?.capabilities;
    const binding = digest(JSON.stringify([member.id, member.runtime, cwd, capabilities]));
    return { targetId: member.id, workerName: member.name, binding, ...(member.workspaceWrite && { workspaceWrite: true }) };
  }

  // A prompt/name edit keeps a grant. Reassigning the ID to another workspace,
  // execution engine or tool profile must not silently widen the scope.
  verify(target: Partial<Target>) {
    check(this.target(target.targetId).binding === target.binding, "unavailable");
  }

  stale(grant: Grant) {
    if (grant.capability !== "worker") return false;
    try {
      for (const target of grant.targets ?? [grant]) this.verify(target);
      return false;
    } catch { return true; }
  }
}
