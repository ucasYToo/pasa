import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstatSync, unlinkSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

export const hooks = {
  SessionStart: ["session.start", "waiting-input"],
  UserPromptSubmit: ["turn.start", "running"],
  Stop: ["turn.stop", "waiting-input"],
  StopFailure: ["turn.stop", "error"],
  Interrupt: ["turn.stop", "waiting-input"],
  SessionEnd: ["session.end", "completed"],
} as const;

export function endpoint(workspace: string) {
  const digest = createHash("sha256").update(workspace).digest("hex").slice(0, 20);
  return join(tmpdir(), `pasa-${process.getuid!()}-${digest}.sock`);
}

export function send(socket: Socket, value: unknown): void {
  socket.write(JSON.stringify(value) + "\n");
}

export function read(socket: Socket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    socket.setTimeout(1500, () => socket.destroy());
    socket.once("close", () => reject(new Error("Observation connection closed")));
    socket.on("error", reject);
    socket.setEncoding("utf8");
    function consume(data: string) {
      buffer += data;
      if (buffer.length > 256 * 1024) return void socket.destroy();
      if (!buffer.includes("\n")) return;
      socket.off("data", consume);
      socket.setTimeout(0);
      try {
        resolve(JSON.parse(buffer));
      } catch {
        socket.destroy();
      }
    }
    socket.on("data", consume);
  });
}

// GUI apps, login services and terminal shells can have different TMPDIRs.
// Only the short, per-user socket name is shared. Its mode is 0600.
export function nativeEndpoint(id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid registration");
  return join("/tmp", "pasa-" + process.getuid!() + "-" + id + ".sock");
}

export function within(root: string, cwd: string) {
  const child = relative(root, cwd);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
}

export async function exchange(workspace: string, packet: object, cwd?: string) {
  if (process.platform === "win32") return;
  const path = cwd ? nativeEndpoint(workspace) : endpoint(workspace);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry?.isSocket() || entry.uid !== process.getuid!()) return;
  const socket = connect(path);
  try {
    if (cwd) {
      const { root } = await read(socket);
      if (typeof root !== "string" || !within(root, cwd)) {
        socket.destroy();
        return;
      }
    }
    const response = read(socket);
    send(socket, packet);
    return { socket, data: await response };
  } catch {
    socket.destroy();
    return undefined;
  }
}

export async function clearStaleSocket(path: string): Promise<void> {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry?.isSocket() || entry.uid !== process.getuid!()) return;
  const probe = connect(path);
  try {
    await once(probe, "connect");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ECONNREFUSED" && lstatSync(path).ino === entry.ino) unlinkSync(path);
  } finally {
    probe.destroy();
  }
}
