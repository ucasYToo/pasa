import { isUtf8 } from "node:buffer";
import { once } from "node:events";
import type { Socket } from "node:net";
import { createServer, type TLSSocket } from "node:tls";
import { validKey } from "./inbox.js";
import { check, tlsOptions, type Destination, type Frame } from "./wire.js";

const lineLimit = 64 * 1024;
const pendingLimit = 512 * 1024;

function send(socket: TLSSocket, frame: Frame) {
  if (!socket.writable) return;
  const line = JSON.stringify(frame) + "\n";
  if (socket.writableLength + Buffer.byteLength(line) > pendingLimit) socket.destroy();
  else socket.write(line);
}

function read(socket: TLSSocket, receive: (frame: Frame) => void) {
  // Bound the incomplete line, even if a sender splits it into one-byte writes.
  const line = Buffer.allocUnsafe(lineLimit);
  let length = 0;
  socket.on("data", (chunk: Buffer) => {
    try {
      let offset = 0;
      while (offset < chunk.length && socket.writable) {
        const newline = chunk.indexOf(10, offset);
        const end = newline === -1 ? chunk.length : newline;
        check(length + end - offset <= lineLimit);
        length += chunk.copy(line, length, offset, end);
        if (newline === -1) return;
        offset = end + 1;
        const bytes = line.subarray(0, length);
        length = 0;
        check(isUtf8(bytes));
        const frame = JSON.parse(bytes.toString("utf8"));
        check(frame && typeof frame === "object" && !Array.isArray(frame));
        receive(frame);
      }
    } catch { socket.destroy(); }
  });
}

function validChunk(data: unknown): data is string {
  if (typeof data !== "string" || !data.length || data.length > 43692) return false;
  const bytes = Buffer.from(data, "base64");
  return bytes.length <= 32768 && bytes.toString("base64") === data;
}

/** Shared PSK authenticates membership. The peers authenticate each opaque inner TLS stream. */
export async function startHub({ host, port, id, secret }: Destination) {
  check(typeof host === "string" && host.trim() && Number.isInteger(port) && port >= 0 && port <= 65535);
  check(validKey(id) && typeof secret === "string" && /^[\w-]{43}$/.test(secret));
  const authenticated = new WeakSet<TLSSocket>();
  const connections = new Set<Socket>();
  const nodes = new Map<string, { name: string; socket: TLSSocket }>();
  let closing: Promise<void> | undefined;

  function broadcast() {
    const list = Array.from(nodes, ([nodeId, { name }]) => ({ nodeId, name }));
    for (const peer of nodes.values()) send(peer.socket, { op: "nodes", nodes: list });
  }

  const server = createServer({
    ...tlsOptions, handshakeTimeout: 5000,
    pskCallback(socket, identity) {
      if (identity !== id) return null;
      authenticated.add(socket);
      return Buffer.from(secret, "base64url");
    },
  }, socket => {
    socket.on("error", () => socket.destroy());
    if (!authenticated.has(socket) || !socket.isSessionReused()) return void socket.destroy();

    let from: string | undefined;
    let deadline = setTimeout(() => socket.destroy(), 5000).unref();
    socket.once("close", () => {
      clearTimeout(deadline);
      if (from && nodes.delete(from) && !closing) broadcast();
    });
    read(socket, packet => {
      const { op, nodeId, name, to, id, data } = packet;
      if (!from) {
        check(op === "register" && validKey(nodeId) && typeof name === "string"
          && name.trim() && name.length <= 48 && !/[\x00-\x1f\x7f-\x9f]/.test(name));
        if (nodes.has(nodeId)) {
          socket.end('{"op":"conflict"}\n');
          return;
        }
        clearTimeout(deadline);
        deadline = setTimeout(() => socket.destroy(), 35000).unref();
        from = nodeId;
        nodes.set(nodeId, { name: name.trim(), socket });
        return broadcast();
      }
      deadline.refresh();
      if (op === "ping") return send(socket, { op: "pong" });
      check((op === "open" || op === "data" || op === "close") && validKey(to) && validKey(id));
      if (op === "data") check(validChunk(data));
      const target = nodes.get(to)?.socket;
      if (target?.writable) send(target, { op, from, id, ...(op === "data" && { data }) });
      else if (op !== "close") send(socket, { op: "close", from: to, id });
    });
  });
  server.maxConnections = 128;
  server.on("tlsClientError", (_, socket) => socket.destroy());
  server.on("connection", socket => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  server.listen({ host, port, exclusive: true });
  await once(server, "listening");
  const address = server.address();
  check(address && typeof address !== "string");
  return {
    port: address.port,
    close() {
      closing ??= new Promise<void>(resolve => server.close(() => resolve()));
      for (const socket of connections) socket.destroy();
      return closing;
    },
  };
}
