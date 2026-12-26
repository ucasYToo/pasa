import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, realpathSync, statSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { isAbsolute } from "node:path";
import { definePlugin, observationProviderKey, type SessionObservation } from "@pasa/types";
import { clearStaleSocket, endpoint, hooks, read, send } from "./transport.js";
export { nativeHooksPlugin, localHooksKey } from "./native.js";

async function observe(workspace: string, receive: (event: SessionObservation) => Promise<void>) {
  const path = endpoint(realpathSync(workspace));
  await clearStaleSocket(path);
  const clients = new Set<Socket>();
  const launches = new Map<string, number>();
  const latest = new Map<string, { generation: number; event: SessionObservation }>();
  let generation = 0;
  let sequence = 0;
  let stopped = false;
  let pending = Promise.resolve();

  function publish(sessionId: string, instanceId: string, kind: SessionObservation["kind"], status: SessionObservation["status"]) {
    if (stopped) return;
    const order = launches.get(instanceId);
    const previous = latest.get(sessionId);
    if (order && previous) {
      if (order < previous.generation) return;
      if (order === previous.generation) {
        const last = previous.event;
        if (last.kind === "session.end" || kind === "session.start" ||
            (last.kind === kind && last.status === status)) return;
        if (kind === "session.end" && last.status === "error") status = "error";
      }
    }
    const event: SessionObservation = {
      workspace, sessionId, kind, status, summary: null, runtime: "claude", machine: "local",
      origin: order ? "external" : "unknown", instanceId: order ? instanceId : "unbound",
      eventId: randomUUID(), sequence: ++sequence, updatedAt: Date.now(),
    };
    if (order) latest.set(sessionId, { generation: order, event });
    pending = pending.then(() => receive(event)).catch(() => console.warn("Pasa hook observation failed"));
  }

  const server = createServer(async (socket) => {
    clients.add(socket);
    let launched: string | undefined;
    socket.on("close", () => {
      clients.delete(socket);
      if (!launched) return;
      for (const { event } of latest.values()) {
        if (event.instanceId === launched && event.kind !== "session.end") {
          publish(event.sessionId, launched, "state", "unknown");
        }
      }
      launches.delete(launched);
    });
    try {
      const packet = await read(socket);
      if (packet.launch === true) {
        launched = randomUUID();
        launches.set(launched, ++generation);
        send(socket, { instanceId: launched });
        return;
      }
      const { event, sessionId, instanceId } = packet;
      if (typeof event === "string" && Object.hasOwn(hooks, event) &&
          typeof sessionId === "string" && /^[0-9a-f-]{36}$/i.test(sessionId)) {
        const [kind, status] = hooks[event as keyof typeof hooks];
        publish(sessionId, typeof instanceId === "string" ? instanceId : "", kind, status);
        send(socket, { accepted: true });
      }
      socket.end();
    } catch {
      socket.destroy();
    }
  });
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o600);
  return async () => {
    if (stopped) return;
    stopped = true;
    for (const client of clients) client.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pending;
  };
}

export const hooksPlugin = definePlugin({
  manifest: {
    id: "observer-hooks", version: "0.1.0", apiVersion: "^1.0.0",
    provides: { [observationProviderKey]: "1.0.0" },
  },
  schema: {
    parse(input: unknown) {
      if (!input || typeof input !== "object" || Object.keys(input).length !== 1 ||
          !("workspace" in input) || typeof input.workspace !== "string" || !isAbsolute(input.workspace) ||
          !statSync(input.workspace).isDirectory()) throw new TypeError("Hooks require one absolute workspace directory");
      if (process.platform === "win32") throw new Error("Claude hook collection requires Unix domain sockets");
      return input.workspace;
    },
  },
  setup(context, workspace) {
    context.provide(observationProviderKey, {
      async subscribe(workspaces, receive) {
        if (workspaces.length !== 1 || workspaces[0] !== workspace) throw new Error("Hook workspace must match subscription");
        const close = await observe(workspace, receive);
        context.onDispose(close);
        return close;
      },
    });
  },
});
