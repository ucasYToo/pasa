import { resolve } from "node:path";
import { definePlugin, withRuntimeModels, RuntimeBusyError, runtimeProviderKey, runtimeSelection, type RuntimeSession, type RuntimeSessionOptions } from "@pasa/types";
import { AppServer, ignoreDisconnectOnShutdown } from "./app-server.js";
import { codexModels, codexSelection } from "./models.js";
import { CodexSession } from "./session.js";
import { disabledFeatures } from "./web-worker.js";

export { codexWebWorkerPlugin, codexTextPlugin } from "./web-worker.js";

type Role = NonNullable<RuntimeSessionOptions["residentRole"]>;

const workspace = {
  entry: "AGENTS.md", skillRoots: [".agents/skills"], discovery: "native", instructionField: "developerInstructions",
} as const;

export const codexRuntimePlugin = withRuntimeModels(definePlugin({
  manifest: {
    id: "runtime-codex",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    provides: { [runtimeProviderKey]: "1.0.0" },
  },
  schema: {
    parse(input: unknown = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new TypeError("Codex configuration must be an object");
      }
      if (Object.keys(input).some((key) => !["cwd", "command", "model", "effort"].includes(key))) {
        throw new TypeError("Unknown Codex configuration field");
      }
      const command = "command" in input ? input.command : "codex";
      const cwd = "cwd" in input ? input.cwd : process.cwd();
      if (typeof command !== "string" || !command.trim() || typeof cwd !== "string" || !cwd.trim()) {
        throw new TypeError("Codex command and cwd must be non-empty strings");
      }
      return { command, cwd: resolve(cwd), defaults: codexSelection(input) };
    },
  },
  async setup(context, { command, cwd, defaults }) {
    const server = new AppServer(command, cwd);
    context.onDispose(() => server.close());
    await server.initialize(true);
    const sessions = new Map<string, CodexSession>();
    // Core closes its handle after each turn. The underlying PA and Shadow
    // threads stay subscribed until a reset, a prompt change or shutdown.
    const residents = new Map<Role, { id: string; cwd: string; instructions: string | undefined }>();
    const opening = new Set<Role>();
    const resuming = new Set<string>();
    async function releaseMain(role?: Role): Promise<void> {
      if (!role) {
        await Promise.all([...residents.keys()].map(releaseMain));
        return;
      }
      const current = residents.get(role);
      if (!current) return;
      residents.delete(role);
      try {
        await sessions.get(current.id)?.close();
      } finally {
        if (server.available) await server.request("thread/unsubscribe", { threadId: current.id });
      }
    }
    context.onDispose(async () => {
      await Promise.all([...residents.keys()].map(role => releaseMain(role).catch(ignoreDisconnectOnShutdown)));
    });
    context.onDispose(async () => {
      await Promise.all([...sessions.values()].map(session => session.close().catch(ignoreDisconnectOnShutdown)));
    });

    async function connect(threadId: string | undefined, options: RuntimeSessionOptions, role?: Role) {
      const direct = options.tools === "none";
      const writable = options.workspaceWrite === true;
      const directory = options.cwd ?? cwd;
      // isolatedDynamicTools requires a *fresh ephemeral* thread. Residents
      // instead use per-thread config on start, resume and writer-conflict fork.
      const noTools = direct && {
        mcp_servers: await server.disableMcp(directory), web_search: "disabled", project_doc_max_bytes: 0,
        features: Object.fromEntries([...disabledFeatures, "goals", "sleep_tool", "request_permissions_tool",
          "skill_mcp_dependency_install"].map(key => [key, false])),
      };
      const params = {
        cwd: directory, sandbox: writable ? "workspace-write" : "read-only",
        approvalPolicy: "never", developerInstructions: options.instructions,
        ...(options.ephemeral && { ephemeral: true }),
        // Do not inherit extra writable roots or network access from a global Codex profile.
        ...(writable && { config: { sandbox_workspace_write: { writable_roots: [], network_access: false } } }),
        ...(options.ephemeral && { config: { project_doc_max_bytes: 0, features: { memories: false } } }),
        ...(noTools && { runtimeWorkspaceRoots: [], config: noTools,
          ...(!threadId && { environments: [], selectedCapabilityRoots: [], useSearchMcp: false }) }),
      };
      let result;
      let forked = false;
      try {
        result = threadId
          ? await server.request("thread/resume", { ...params, threadId })
          : await server.request("thread/start", params);
      } catch (error) {
        // Only recover before turn/start. Never re-submit a message or take
        // ownership of a Worker that may still be executing elsewhere.
        if (!role || !threadId || !(error instanceof Error)
            || error.message !== `thread ${threadId} already has an active writer`) throw error;
        forked = true;
        try {
          result = await server.request("thread/fork", { ...params, threadId });
        } catch {
          throw new RuntimeBusyError();
        }
      }
      const { thread } = result;
      if (!thread?.id || typeof thread.id !== "string") throw new Error("Invalid Codex thread ID");
      if (direct && (result.sandbox?.type !== "readOnly" || result.sandbox.networkAccess !== false ||
          result.approvalPolicy !== "never" || result.cwd !== directory || result.runtimeWorkspaceRoots?.length)) {
        await server.request("thread/unsubscribe", { threadId: thread.id }).catch(ignoreDisconnectOnShutdown);
        throw new Error("Codex did not confirm the requested read-only session");
      }
      if (writable && (result.sandbox?.type !== "workspaceWrite" || result.sandbox.networkAccess !== false
          || result.approvalPolicy !== "never" || result.cwd !== params.cwd
          || result.sandbox.writableRoots?.some(path => path !== params.cwd)
          || result.runtimeWorkspaceRoots?.some(path => path !== params.cwd))) {
        await server.request("thread/unsubscribe", { threadId: thread.id }).catch(ignoreDisconnectOnShutdown);
        throw new Error("Codex did not confirm the requested Worker workspace");
      }
      if (options.ephemeral && thread.ephemeral !== true) {
        await server.request("thread/unsubscribe", { threadId: thread.id }).catch(ignoreDisconnectOnShutdown);
        throw new Error("Codex did not confirm an ephemeral thread");
      }
      const invalid = forked
        ? thread.id === threadId || (thread.forkedFromId != null && thread.forkedFromId !== threadId)
        : threadId && thread.id !== threadId;
      if (invalid) throw new Error("Invalid Codex thread ID");
      return thread.id;
    }

    function inUse(id: string) {
      return sessions.has(id) || [...residents.values()].some(current => current.id === id);
    }

    async function open(threadId?: string, options: RuntimeSessionOptions = {}): Promise<RuntimeSession> {
      if (threadId === "") throw new Error("Missing Codex thread ID");
      if (options.workspaceWrite && (options.residentRole || options.keepAlive || options.ephemeral || options.tools)) {
        throw new TypeError("Workspace writes require a regular Codex Worker session");
      }
      if (options.ephemeral && (threadId !== undefined || options.keepAlive)) throw new TypeError("Expected a fresh ephemeral session");
      const role = options.keepAlive && options.tools === "none" ? options.residentRole : undefined;
      const directory = options.cwd ?? cwd;
      const current = role && residents.get(role);
      const roleBusy = (role && opening.has(role)) || (current && sessions.has(current.id));
      const idBusy = threadId && (resuming.has(threadId) || (threadId !== current?.id && inUse(threadId)));
      if (roleBusy || idBusy) throw new Error("Session is already open");
      if (role) opening.add(role);
      if (threadId) resuming.add(threadId);
      try {
        let id: string;
        if (current && current.id === threadId && current.cwd === directory &&
            current.instructions === options.instructions && server.available) {
          id = current.id;
        } else {
          if (current) await releaseMain(role);
          id = await connect(threadId, options, role);
          if (inUse(id)) throw new Error("Session is already open");
          if (role) residents.set(role, { id, cwd: directory, instructions: options.instructions });
        }
        const selection = runtimeSelection(options, defaults);
        const session = new CodexSession(id, server, () => { sessions.delete(id); }, options.tools === "none" ? "direct" : false,
          undefined, selection, !!role, options.ephemeral);
        sessions.set(id, session);
        return session;
      } finally {
        if (role) opening.delete(role);
        if (threadId) resuming.delete(threadId);
      }
    }

    context.provide(runtimeProviderKey, {
      id: "codex", cwd, workspace,
      instructionScope: "session",
      resumeScope: `codex:${cwd}`, resumeScopeFor: directory => `codex:${directory}`,
      async detect() {
        return server.available ? { interrupt: true, resume: true } : null;
      },
      open: (options) => open(undefined, options),
      resume: open,
      releaseMain,
    });
  },
}), codexModels, workspace);
