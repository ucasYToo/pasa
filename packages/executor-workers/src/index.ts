import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { meshInstructions, readOnlyWorker } from "./mesh.js";
import { existingDirectory, prepareWorkerDirectory, workerDirectory } from "./workspace.js";
export { prepareWorkerDirectory, workerDirectory, workerRoot } from "./workspace.js";
import { agentInstructions, completedText, corePlugin, parseStartupPrompt, sessionEvent, sessionServiceKey } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { claudePlugin, restrictedClaudePlugin } from "@pasa/runtime-claude";
import { codexRuntimePlugin, codexTextPlugin, codexWebWorkerPlugin } from "@pasa/runtime-codex";
import { deepseekPlugin, deepseekResumeScope, restrictedDeepseekPlugin } from "@pasa/runtime-deepseek";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";
import { createServiceKey, definePlugin, isMeshWorker, isWorkerRuntimeOverride, jobExecutorKey, meshSensitive, runtimeSelection, type RuntimeSelection, type Job, type PluginContext } from "@pasa/types";

// Keep pre-launch model discovery next to the plugin factory. Listing models
// must not start an assistant, allocate a conversation or run a user turn.
export const runtimeCatalog = {
  codex: codexRuntimePlugin,
  claude: claudePlugin,
  deepseek: deepseekPlugin,
};
const runtimes = {
  ...runtimeCatalog,
  "fake-echo": echoRuntimePlugin,
  "fake-stream": streamRuntimePlugin,
};

function supported(value: unknown): value is keyof typeof runtimes {
  return isWorkerRuntimeOverride(value) && Object.hasOwn(runtimes, value);
}

export interface Worker extends RuntimeSelection {
  id: string;
  name: string;
  runtime: "inherit" | keyof typeof runtimes;
  cwd: string;
  instructions: string;
  timeoutMs: number;
  /** An isolated Codex worker for public lookups. No shared directory or resumable sessions. */
  webSearch?: boolean;
  /** Local opt-in, scoped to this Worker's Codex sessions. */
  workspaceWrite?: boolean;
  /** Include this member's completed work in memory review. Defaults to on for regular Workers. */
  memoryReview?: boolean;
}

export function workerMemoryReview(worker: Pick<Worker, "webSearch" | "memoryReview">) {
  return !worker.webSearch && worker.memoryReview !== false;
}

type RestrictedLauncher = { command?: string; provider?: string };

// Change a role without mutating an executing job or opening another runtime.
export const workerRolesKey = createServiceKey<{
  set(id: string, name: string, instructions: string): void;
  /** Local bootstrap only. An isolated Worker cannot use the PA's process. */
  bindRestrictedRuntime?(settings: RestrictedLauncher): void;
  /** Private, per-run guidance. Never included in the roster visible to PA. */
  bindWorkspace?(id: string, read: (runtime?: string) => string): void;
}>("pasa.workers.roles");

function config(input: unknown) {
  if (!input || typeof input !== "object" || !("workers" in input) || !Array.isArray(input.workers)
    || !("defaultWorker" in input) || typeof input.defaultWorker !== "string"
    || Object.keys(input).some(key => !["workers", "defaultWorker", "inheritedCwd", "inheritedSelection"].includes(key))) {
    throw new TypeError("Expected workers and defaultWorker");
  }
  const workers = new Map<string, Worker>();
  for (const row of input.workers) {
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(row.id)
      || workers.has(row.id) || typeof row.name !== "string" || !row.name.trim()
      || typeof row.runtime !== "string" || (row.runtime !== "inherit" && !supported(row.runtime))
      || row.id === "." || row.id === ".."
      || typeof row.cwd !== "string" || row.cwd.includes("\0") || (row.cwd && !row.cwd.trim())
      || ("webSearch" in row && (typeof row.webSearch !== "boolean" || row.runtime !== "codex"))
      || ("workspaceWrite" in row && (typeof row.workspaceWrite !== "boolean" || row.runtime !== "codex" || row.webSearch))
      || ("memoryReview" in row && typeof row.memoryReview !== "boolean")
      || (row.webSearch && row.cwd !== "")
      || !Number.isInteger(row.timeoutMs)
      || row.timeoutMs < 0 || row.timeoutMs > 2_147_483_647
      || Object.keys(row).some(key => !["id", "name", "runtime", "cwd", "instructions", "timeoutMs", "webSearch", "workspaceWrite", "memoryReview", "model", "effort"].includes(key))) {
      throw new TypeError("Invalid or duplicate Worker configuration");
    }
    const selection = runtimeSelection(row);
    if (row.runtime !== "inherit" && (selection.model || selection.effort)) {
      const adapter = runtimes[row.runtime as keyof typeof runtimes];
      if (!("models" in adapter)) throw new TypeError("Worker runtime does not support model selection");
      adapter.models.validate(selection);
    }
    const instructions = parseStartupPrompt(row.instructions, "Worker");
    workers.set(row.id, { ...row, instructions });
  }
  if (!workers.has(input.defaultWorker)) throw new TypeError("Unknown defaultWorker");
  const inheritedCwd = "inheritedCwd" in input ? input.inheritedCwd : undefined;
  if (inheritedCwd !== undefined && (typeof inheritedCwd !== "string" || !inheritedCwd.trim())) {
    throw new TypeError("Invalid inherited Worker directory");
  }
  const inheritedSelection = runtimeSelection("inheritedSelection" in input ? input.inheritedSelection : {});
  return { workers, defaultWorker: input.defaultWorker, inheritedSelection, inheritedCwd };
}

async function startWorker(ctx: PluginContext, worker: Worker, isolated?: RestrictedLauncher): Promise<Kernel> {
  if (worker.runtime === "inherit") throw new Error("Inherited Worker must use the main runtime");
  const text = isolated && worker.runtime === "codex";
  const runtime = text ? codexTextPlugin(isolated)
    : isolated && worker.runtime === "claude" ? restrictedClaudePlugin
    : isolated && worker.runtime === "deepseek" ? restrictedDeepseekPlugin
    : worker.webSearch ? codexWebWorkerPlugin : runtimes[worker.runtime];
  const forward = definePlugin({
    manifest: { id: "worker-events", version: "0.1.0", apiVersion: "^1.0.0" },
    setup(child) {
      child.on(sessionEvent, event => ctx.emit(sessionEvent, event));
    },
  });
  const kernel = new Kernel([runtime, corePlugin, forward]);
  await kernel.start({
    schemaVersion: 1,
    plugins: [
      { id: runtime.manifest.id, ...(!text && !worker.webSearch && !worker.runtime.startsWith("fake-") &&
        { config: { cwd: worker.cwd, ...isolated } }) },
      { id: "core" },
      { id: "worker-events" },
    ],
  });
  return kernel;
}

export const workersPlugin = definePlugin({
  manifest: {
    id: "executor-workers", version: "0.1.0", apiVersion: "^1.0.0",
    requires: { services: { [sessionServiceKey]: "^1.1.0" } },
    provides: { [jobExecutorKey]: "1.0.0", [workerRolesKey]: "1.0.0" },
  },
  schema: { parse: config },
  setup(ctx, { workers, defaultWorker, inheritedCwd, inheritedSelection }) {
    const parent = ctx.get(sessionServiceKey);
    const paDirectory = resolve(inheritedCwd ?? parent.cwd ?? "");
    let launcher: RestrictedLauncher = {};
    const children = new Map<string, Promise<Kernel>>();
    // Terminal results and trace events are immutable. Don't replay their tools on every Web refresh.
    const searches = new Map<string, string>();
    const shutdown = new AbortController();

    async function sessions(worker: Worker, scope: string) {
      if (worker.runtime === "inherit") return parent;
      // Different assignments to one member can use independent runtimes concurrently.
      let pending = children.get(scope);
      if (!pending) {
        pending = startWorker(ctx, worker).catch(error => {
          children.delete(scope);
          throw error;
        });
        children.set(scope, pending);
      }
      return (await pending).get(sessionServiceKey);
    }

    ctx.onDispose(async () => {
      shutdown.abort();
      await Promise.all([...children.values()].map(kernel => kernel.then(child => child.stop(), () => {})));
      children.clear();
    });

    function select(id: string, override?: string): Worker {
      const worker = workers.get(id);
      if (!worker) throw new Error(`Unknown Worker: ${id}`);
      if (override === undefined) return worker;
      if (worker.webSearch || !supported(override)) {
        throw new Error("Worker does not support this runtime override");
      }
      if (override === (worker.runtime === "inherit" ? parent.runtimeId : worker.runtime)) return worker;
      // The original model and effort belong to another runtime's catalogue.
      const { model, effort, workspaceWrite, ...base } = worker;
      return { ...base, runtime: override };
    }

    function usesDirectory(worker: Worker) {
      return !worker.webSearch && (worker.runtime === "inherit"
        ? !!(parent.cwd || inheritedCwd || worker.cwd) : !worker.runtime.startsWith("fake-"));
    }

    function resolveCwd(id: string, override?: string, requested?: string) {
      const worker = select(id, override);
      if (!usesDirectory(worker)) {
        if (requested !== undefined) throw new Error("此成员的运行时不支持选择工作目录。");
        return;
      }
      return requested === undefined ? workerDirectory(paDirectory, worker) : existingDirectory(requested);
    }

    // New adapters must explicitly support an ephemeral, tool-free Worker.
    function supportsWebhook(worker: Worker) {
      const runtime = worker.runtime === "inherit" ? parent.runtimeId : worker.runtime;
      return !worker.webSearch && !isMeshWorker(worker.id) &&
        (runtime === "codex" || runtime === "claude" || runtime === "deepseek" || runtime === "fake-echo");
    }

    // Validate synchronously before requeueing. The selected adapter is only started on demand.
    function route(job: Job) {
      const id = job.workerId ?? defaultWorker;
      let worker = select(id, job.runtimeOverride);
      const inherited = worker.runtime === "inherit";
      const effective = inherited ? parent.runtimeId : worker.runtime;
      const source = job.externalSource;
      if (source?.kind === "webhook" || job.key?.startsWith("webhook:")) {
        if (source?.kind !== "webhook" || job.key !== "webhook:" + source.requestId ||
            job.permission !== "readOnly" || !job.checkMeshRead || !supportsWebhook(worker) ||
            meshSensitive(job.goal) || meshSensitive(worker.instructions)) {
          throw new Error("Webhook 只允许已授权的只读任务 / Unauthorized read-only webhook job");
        }
      }
      if (source) {
        if (!source.nodeId || !source.requestId || !["consult", "dispatch", "webhook"].includes(source.kind) ||
            !job.workerId || job.runtimeOverride || job.continueFrom || job.retryOf ||
            (job.cwd && job.cwd !== resolveCwd(id))) {
          throw new Error("外部来源或工作区不符 / Mesh or webhook origin or workspace mismatch");
        }
        if (job.permission !== "readOnly" && !(source.kind === "dispatch" && job.permission === "full" && worker.workspaceWrite)) {
          throw new Error("Mesh 权限不符。请改用 readOnly 或取得可写委托授权 / Mesh permission mismatch. Use readOnly or request write access.");
        }
        if (worker.webSearch || !supported(effective) || (job.permission === "readOnly" && (job.sessionId || job.sessionScope))) {
          throw new Error("此成员不支持本次受限委托或续接 / Unsupported restricted Worker or session resume");
        }
      }
      if (job.permission === "readOnly" && worker.workspaceWrite) worker = { ...worker, workspaceWrite: false };
      const hasDirectory = usesDirectory(worker);
      if (job.cwd && !hasDirectory) throw new Error("当前运行时无法使用原工作目录。");
      function binding(cwd: string) {
        // Sessions pinned at dispatch are independent of the current PA and Worker defaults.
        // Preserve the old binding format when reading jobs created before cwd was recorded.
        const location = inherited
          ? job.cwd ? [parent.runtimeId, parent.resumeScopeFor?.(cwd) ?? parent.resumeScope, cwd]
            : [parent.runtimeId, parent.resumeScope, ...(cwd && cwd !== paDirectory ? [cwd] : [])]
          : worker.runtime === "deepseek" ? deepseekResumeScope(cwd) : cwd;
        return JSON.stringify(["worker", id, worker.runtime, location, ...(worker.workspaceWrite ? ["workspace-write"] : []),
          ...(source ? ["mesh", source.nodeId, source.requestId, source.kind, job.permission] : [])]);
      }
      // Old unconfigured Workers ran in PA's directory (inherit) or the launcher
      // directory (standalone). Only an existing matching session can reuse it.
      const legacy = !job.cwd && !job.workerId && inherited && !worker.cwd && job.sessionScope === parent.resumeScope;
      if (job.cwd) {
        // Only a new default workspace may be created. Never recreate a missing checkout on resume.
        if (job.sessionId || worker.cwd || job.cwd !== workerDirectory(paDirectory, worker)) {
          worker = { ...worker, cwd: job.cwd };
        }
      } else if (hasDirectory && !worker.cwd && job.sessionId) {
        const previous = workers.get(id)?.runtime === "inherit" ? paDirectory : process.cwd();
        if (legacy || job.sessionScope === binding(previous)) worker = { ...worker, cwd: previous };
      }
      const cwd = hasDirectory ? workerDirectory(paDirectory, worker) : "";
      const scope = binding(cwd);
      const resumable = inherited ? !!parent.resumeScope
        : !worker.webSearch && !worker.runtime.startsWith("fake-");
      if ((job.continueFrom && !job.sessionId && !worker.webSearch) || (job.sessionId && (!resumable || (job.sessionScope !== scope && !legacy)))) {
        throw new Error("Resume this job with its original Worker, runtime and working directory");
      }
      return { worker, scope, cwd, effective };
    }

    const workspaces = new Map<string, (runtime?: string) => string>();
    ctx.provide(workerRolesKey, {
      bindRestrictedRuntime({ command, provider }) {
        launcher = {
          ...(command && { command: command.includes("/") || command.includes(sep) ? resolve(paDirectory, command) : command }),
          ...(provider && { provider }),
        };
      },
      bindWorkspace(id, read) { workspaces.set(id, read); },
      set(id, name, instructions) {
        const worker = workers.get(id) ?? { id, runtime: "inherit", cwd: "", timeoutMs: 0 };
        const next = config({ workers: [{ ...worker, name, instructions }], defaultWorker: id });
        workers.set(id, next.workers.get(id)!);
      },
    });
    ctx.provide(jobExecutorKey, {
      id: "executor-workers",
      concurrency: 3,
      webhookWorkers() { return [...workers.values()].filter(supportsWebhook).map(worker => worker.id); },
      get workers() {
        return [...workers.values()].map(worker => ({
          id: worker.id, name: worker.name, instructions: worker.instructions, runtime: worker.runtime,
          ...(worker.webSearch && { capabilities: ["web.search"] }),
          ...(worker.workspaceWrite && { capabilities: ["workspace.write"] }),
          ...(!workerMemoryReview(worker) && { memoryReview: false }),
        }));
      },
      defaultWorker,
      resolveCwd,
      validateRuntime(id, runtime) { select(id, runtime); },
      canContinue(job) {
        if (job.externalSource || job.status !== "succeeded" || !job.workerId || !job.sessionId || !job.sessionScope) return false;
        try { route(job); return true; } catch { return false; }
      },
      canFollowUp(job, history) {
        // An ID can be reassigned. Check the original search, not just today's roster.
        if (job.externalSource || job.status !== "succeeded" || !job.workerId || !workers.get(job.workerId)?.webSearch
            || job.sessionId || job.sessionScope || job.runtimeOverride || !job.output?.trim()) return false;
        if (searches.get(job.id) === job.traceId) return true;
        const found = history().some(e => e.jobId === job.id && e.traceId === job.traceId && e.actor === "worker"
          && e.runtime === "codex" && e.operation === "tool" && e.toolName === "webSearch" && e.phase === "completed");
        if (found) searches.set(job.id, job.traceId);
        return found;
      },
      validateResume(job) {
        route(job);
        if (job.cwd) existingDirectory(job.cwd);
      },
      async execute(job, signal, bindSession) {
        const { worker, scope, cwd, effective } = route(job);
        const isolated = !!job.externalSource && job.permission === "readOnly";
        const deadline = new AbortController();
        const stop = AbortSignal.any([signal, shutdown.signal, deadline.signal]);
        stop.throwIfAborted();
        const timer = worker.timeoutMs > 0 ? setTimeout(() => {
          deadline.abort(new Error(`Worker ${worker.id} timed out after ${worker.timeoutMs} ms`));
        }, worker.timeoutMs) : undefined;
        let trace: ReturnType<typeof bindSession> | undefined;
        async function turn(service: typeof parent, request?: string) {
          stop.throwIfAborted();
          const prompt = request ?? (job.sessionId && !job.continueFrom
            ? `继续之前中断的任务。先核对已完成的步骤，避免重复操作。原任务为\n${job.goal}`
            : job.goal);
          const instructions = worker.webSearch ? agentInstructions("search", worker.instructions)
            : agentInstructions("worker", [!job.externalSource && workspaces.get(worker.id)?.(service.runtimeId ?? undefined), worker.instructions].filter(Boolean).join("\n"));
          const events = await service.runTurn(prompt, stop, {
            ...(isolated ? { tools: "none" as const, ephemeral: true } : worker.runtime === "inherit" && cwd ? { cwd } : {}),
            ...(worker.workspaceWrite && { workspaceWrite: true }),
            ...runtimeSelection(worker, worker.runtime === "inherit" ? inheritedSelection : undefined),
            ...(parent.inspector && { inspector: parent.inspector }),
            ...(job.sessionId && { resumeId: job.sessionId }),
            instructions: job.externalSource ? instructions + "\n" + meshInstructions(job, !trace) : instructions,
            onOpen(id) {
              return trace = bindSession(id, !isolated && service.resumeScope ? scope : undefined, service.runtimeId ?? undefined);
            },
          });
          if (isolated && events.some(event => event.type === "tool")) throw new Error("Unexpected tool during isolated Mesh request");
          return completedText(events);
        }
        async function run() {
          if (!isolated) {
            if (cwd) prepareWorkerDirectory(paDirectory, worker);
            // A full job pins its own session scope, but may reuse the Worker process.
            const key = job.externalSource ? JSON.stringify(["mesh", worker.id, cwd]) : scope;
            return turn(await sessions({ ...worker, cwd }, key));
          }
          if (!supported(effective)) throw new Error("Unsupported restricted Worker");
          // A read-only shell could still read home directories and private checkouts.
          // Give the isolated runtime no native tools. The host only handles
          // bounded structured requests against this member's publication area.
          const scratch = await mkdtemp(join(tmpdir(), "pasa-mesh-worker-"));
          try {
            stop.throwIfAborted();
            job.checkMeshRead?.();
            const child = await startWorker(ctx, { ...worker, runtime: effective, cwd: scratch },
              worker.runtime === "inherit" ? launcher : {});
            try {
              const service = child.get(sessionServiceKey);
              return await readOnlyWorker(job, cwd, !worker.cwd, stop, prompt => turn(service, prompt), async event => {
                if (trace) await ctx.emit(sessionEvent, { turnId: trace.spanId, trace, event });
              });
            }
            finally { await child.stop(); }
          } finally { await rm(scratch, { recursive: true, force: true }); }
        }
        // A shared runtime may still be booting when this particular job times out.
        let abort!: () => void;
        const cancelled = new Promise<never>((_, reject) => {
          abort = () => reject(stop.reason);
          stop.addEventListener("abort", abort, { once: true });
        });
        try {
          return await Promise.race([run(), cancelled]);
        } finally {
          stop.removeEventListener("abort", abort);
          clearTimeout(timer);
        }
      },
    });
  },
});
