import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, realpathSync, statSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createServiceKey, definePlugin, externalSessionEvent, localJournalKey, observationProviderKey,
  type LocalRegistration, type LocalStep, type SessionObservation,
} from "@pasa/types";
import type { HookAdapter } from "./adapter.js";
import { claudeAdapter } from "./claude.js";
import { codexAdapter } from "./codex.js";
import { dshAdapter } from "./dsh.js";
import { normalizer, type HookStep } from "./normal.js";
import { clearStaleSocket, nativeEndpoint, read, send, within } from "./transport.js";

const adapters = new Map<string, HookAdapter>([
  ["claude", claudeAdapter], ["codex", codexAdapter], ["deepseek", dshAdapter],
]);
const receiver = fileURLToPath(new URL("native-capture.js", import.meta.url));
// The existing POSIX socket protocol and journal both accept a directory
// boundary. Its filesystem root covers all incoming cwd values without
// enumerating directories or changing a previously granted narrower scope.
const allFolders = sep;

function observationRoot(workspace: unknown) {
  if (workspace === undefined) return allFolders;
  // Older clients explicitly authorize a folder. Never widen a malformed path.
  if (typeof workspace !== "string" || !isAbsolute(workspace) || !statSync(workspace).isDirectory()) {
    throw new Error("无效的观察目录。");
  }
  return realpathSync(workspace);
}

export const localHooksKey = createServiceKey<{
  snapshot(): object[];
  configure(input: unknown): Promise<void>;
  read(runtime: string, sessionId: string): LocalStep[];
}>("pasa.local.hooks");

async function listen(source: LocalRegistration, ingest: (data: Record<string, unknown>, cwd: string) => Promise<void>) {
  const path = nativeEndpoint(source.command[3]!);
  await clearStaleSocket(path);
  const clients = new Set<Socket>();
  const server = createServer(async socket => {
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
    try {
      send(socket, { root: source.workspace });
      const packet = await read(socket);
      const cwd = packet.workspace;
      if (packet.runtime === source.runtime && typeof cwd === "string" && isAbsolute(cwd)
          && (source.workspace === allFolders || (realpathSync(cwd) === cwd && within(source.workspace, cwd)))) {
        await ingest(packet, cwd);
      }
      socket.end("{}\n");
    } catch { socket.destroy(); }
  });
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o600);
  return () => {
    for (const client of clients) client.destroy();
    server.close();
  };
}

export const nativeHooksPlugin = definePlugin({
  manifest: {
    id: "observer-native", version: "0.1.0", apiVersion: "^1.0.0",
    requires: { services: { [localJournalKey]: "^1.0.0" } },
    provides: { [localHooksKey]: "1.0.0", [observationProviderKey]: "1.0.0" },
  },
  setup(ctx) {
    const journal = ctx.get(localJournalKey);
    const supported = journal.persistent && process.platform !== "win32";
    const sources = new Map(journal.registrations().map(row => [row.runtime, row]));
    const listeners = new Map<string, () => void>();
    const pending = new Map<string, HookStep>();
    const since = Date.now();
    let sequence = 0;
    let receive: ((item: SessionObservation) => Promise<void>) | undefined;
    let busy = false;
    let checkedAt = 0;
    let states: object[] = [];

    function authorized(item: { runtime: string; workspace: string }) {
      const source = sources.get(item.runtime);
      return !!source && listeners.has(item.runtime) && within(source.workspace, item.workspace);
    }

    // The journal and activity view both follow the accepted lifecycle event.
    // Raw text is private to the collector and never enters Shadow's wake payload.
    ctx.on(externalSessionEvent, item => {
      const step = pending.get(item.eventId);
      if (step && item.origin === "external" && authorized(item)) {
        journal.append(item, { ...step, traceId: item.trace.traceId });
      }
    });

    async function connect(source: LocalRegistration) {
      const normalize = normalizer(source.runtime);
      const close = await listen(source, async (packet, workspace) => {
        if (!receive || sources.get(source.runtime) !== source) return;
        const pair = normalize(packet, workspace, ++sequence);
        if (!pair) return;
        pending.set(pair.step.id, pair.step);
        try { await receive(pair.observation); }
        finally { pending.delete(pair.step.id); }
      });
      if (!receive) { close(); throw new Error("服务正在停止。"); }
      listeners.set(source.runtime, close);
    }

    ctx.provide(observationProviderKey, {
      authorized,
      history: () => journal.sessions().filter(authorized).map(item =>
        item.updatedAt < since && ["running", "waiting-input"].includes(item.status)
          ? { ...item, status: "unknown" as const } : item),
      async subscribe(_, listener) {
        receive = listener;
        if (supported) for (const source of sources.values()) {
          if (!adapters.has(source.runtime)) continue;
          try { await connect(source); }
          catch { console.warn("Pasa local observer unavailable", source.runtime); }
        }
        return () => {
          receive = undefined;
          for (const close of listeners.values()) close();
          listeners.clear();
        };
      },
    });

    ctx.provide(localHooksKey, {
      snapshot() {
        // A burst of live trace updates should not reread the user's settings on every step.
        if (Date.now() - checkedAt < 5000) return states;
        checkedAt = Date.now();
        states = [...adapters].map(([runtime, adapter]) => {
          const source = sources.get(runtime);
          let registered = false;
          if (source) {
            try { registered = adapter.registered(source.command); }
            catch { /* A changed or malformed native file needs manual attention. */ }
          }
          return {
            runtime, supported, paths: adapter.paths(), enabled: !!source, registered,
            listening: listeners.has(runtime),
            ...(source && source.workspace !== allFolders && { workspace: source.workspace }),
          };
        });
        return states;
      },
      read(runtime, sessionId) {
        const root = sources.get(runtime)?.workspace;
        return root && listeners.has(runtime) ? journal.read(runtime, sessionId, root) : [];
      },
      async configure(input) {
        if (!input || typeof input !== "object" || !supported || !receive || busy) throw new Error("观察设置不可用。");
        const { runtime, enabled, workspace } = input as Record<string, unknown>;
        const adapter = typeof runtime === "string" && adapters.get(runtime);
        if (!adapter || typeof runtime !== "string" || typeof enabled !== "boolean") throw new Error("无效的观察设置。");
        const prior = sources.get(runtime);
        busy = true;
        try {
          if (!enabled) {
            if (!prior) return;
            adapter.configure(prior.command, false);
            listeners.get(runtime)?.();
            sources.delete(runtime);
            listeners.delete(runtime);
            journal.forget(runtime);
            return;
          }
          const root = observationRoot(workspace);
          if (prior && root !== allFolders && prior.workspace !== root) throw new Error("更换目录前请先关闭观察。");
          const source = prior ?? { runtime, workspace: root, command: [process.execPath, receiver, runtime, randomUUID()] };
          if (!listeners.has(runtime)) await connect(source);
          try {
            adapter.configure(source.command, true);
            journal.register({ ...source, workspace: root });
            // The live socket reads this shared registration on every event.
            // Keep the exact command (and Codex trust) when expanding an old grant.
            source.workspace = root;
            sources.set(runtime, source);
          } catch (error) {
            if (!prior) {
              listeners.get(runtime)?.();
              listeners.delete(runtime);
              if (adapter.registered(source.command)) adapter.configure(source.command, false);
            }
            throw error;
          }
        } finally { busy = false; checkedAt = 0; }
      },
    });
  },
});
