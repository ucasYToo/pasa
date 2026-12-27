import { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { token } from "./store.js";
import { authenticated, check, dial, exchangeOver, PackError, type Credential, type Destination, type Frame } from "./wire.js";

interface Member { nodeId: string; name: string }
type Status = "connecting" | "online" | "offline" | "denied" | "conflict" | "disabled";
type Accept = (from: string, stream: Duplex) => void;
const validId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

function member(entry: Member): Member {
  check(validId(entry?.nodeId) && typeof entry.name === "string" && entry.name.length > 0 &&
    entry.name.length <= 48 && !/[\x00-\x1f\x7f-\x9f]/.test(entry.name));
  return { nodeId: entry.nodeId, name: entry.name };
}

// Multiplex short-lived end-to-end TLS exchanges over one outbound registration.
// Control frames contain presence and addressing only. Neither hub nor other
// members need a listener address, a grant secret or access to the Web console.
export class HubClient {
  private status: Status = "disabled";
  private members = new Map<string, Member>();
  private socket: TLSSocket | undefined;
  private streams = new Map<string, Duplex>();
  private retry: NodeJS.Timeout | undefined;
  private failures = 0;

  constructor(private endpoint: Destination, private self: Member, private accept: Accept) {}

  get id() { return this.endpoint.id; }

  snapshot() {
    const { id, host, port } = this.endpoint;
    return { id, host, port, status: this.status, nodes: [...this.members.values()] };
  }

  async exchange(peer: Credential & { nodeId: string }, packet: Frame, signal?: AbortSignal) {
    check(this.status === "online" && this.members.has(peer.nodeId), "offline");
    signal?.throwIfAborted();
    const id = token();
    const socket = this.open(peer.nodeId, id);
    this.send({ op: "open", id, to: peer.nodeId });
    try { return await exchangeOver(dial({ ...peer, socket }), packet, signal); }
    finally { socket.destroy(); }
  }

  private send(frame: Frame) {
    const socket = this.socket;
    if (!socket || socket.destroyed) return;
    if (socket.writableLength > 2_097_152) return void socket.destroy();
    socket.write(JSON.stringify(frame) + "\n");
  }

  private open(to: string, id: string) {
    const key = to + "/" + id;
    check(this.streams.size < 32 && !this.streams.has(key), "busy");
    const stream = new Duplex({
      read() {},
      write: (chunk: Buffer, _encoding, done) => {
        for (let offset = 0; offset < chunk.length; offset += 32768) {
          const data = chunk.subarray(offset, offset + 32768).toString("base64");
          this.send({ op: "data", to, id, data });
        }
        done();
      },
    });
    const timeout = setTimeout(() => stream.destroy(), 11000);
    stream.on("error", () => stream.destroy());
    stream.once("close", () => {
      clearTimeout(timeout);
      if (this.streams.get(key) !== stream) return;
      this.streams.delete(key);
      this.send({ op: "close", to, id });
    });
    this.streams.set(key, stream);
    return stream;
  }

  private forward(packet: Frame) {
    const { from, id, op, data } = packet;
    check(validId(from) && validId(id) && from !== this.self.nodeId);
    const stream = this.streams.get(from + "/" + id);
    if (op === "open") {
      if (stream || this.streams.size >= 32 || !this.members.has(from)) {
        this.send({ op: "close", to: from, id });
      } else this.accept(from, this.open(from, id));
    } else if (stream && !stream.destroyed) {
      if (op === "close") stream.push(null);
      else if (op === "data" && typeof data === "string" && data.length <= 43692 && stream.readableLength < 262144) {
        stream.push(Buffer.from(data, "base64"));
      } else stream.destroy();
    }
  }

  private clear() {
    for (const stream of this.streams.values()) stream.destroy();
    this.streams.clear();
    this.members.clear();
  }

  close() {
    this.status = "disabled";
    clearTimeout(this.retry);
    this.socket?.destroy();
    this.socket = undefined;
    this.clear();
  }

  // A user-initiated join is saved only after registration. An already saved
  // membership reconnects in the background and never blocks PA startup.
  connect(): Promise<void> {
    this.status = "connecting";
    const socket = this.socket = dial(this.endpoint);
    const timeout = setTimeout(() => socket.destroy(), 6000);
    let heartbeat: NodeJS.Timeout | undefined;
    return new Promise((resolve, reject) => {
      let reason: "offline" | "denied" | "conflict" = "offline";
      socket.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code?.startsWith("ERR_SSL")) reason = "denied";
        socket.destroy();
      });
      socket.once("close", () => {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        reject(new PackError(reason));
        if (socket !== this.socket) return;
        this.socket = undefined;
        this.clear();
        this.status = reason;
        const wait = Math.min(30000, 500 * 2 ** Math.min(6, this.failures++));
        this.retry = setTimeout(() => void this.connect().catch(() => {}), wait);
        this.retry.unref();
      });
      socket.once("secureConnect", () => {
        if (socket !== this.socket || !authenticated(socket)) return void socket.destroy();
        this.send({ op: "register", nodeId: this.self.nodeId, name: this.self.name });
        let buffer = "";
        let lastReceived = Date.now();
        heartbeat = setInterval(() => {
          if (Date.now() - lastReceived > 35000) socket.destroy();
          else this.send({ op: "ping" });
        }, 10000);
        socket.setEncoding("utf8");
        socket.on("data", (part: string) => {
          if (socket !== this.socket || socket.destroyed) return;
          buffer += part;
          try {
            let end;
            while ((end = buffer.indexOf("\n")) >= 0) {
              check(end <= 65536);
              const frame = JSON.parse(buffer.slice(0, end));
              buffer = buffer.slice(end + 1);
              lastReceived = Date.now();
              if (frame?.op === "conflict") {
                reason = "conflict";
                return void socket.destroy();
              }
              if (frame?.op === "nodes") {
                check(Array.isArray(frame.nodes) && frame.nodes.length <= 512);
                const nodes: Member[] = frame.nodes.map(member);
                check(nodes.some(node => node.nodeId === this.self.nodeId));
                this.members = new Map(nodes.filter(n => n.nodeId !== this.self.nodeId).map(n => [n.nodeId, n]));
                for (const [key, stream] of this.streams) {
                  if (!this.members.has(key.slice(0, 32))) stream.destroy();
                }
                clearTimeout(timeout);
                this.status = "online";
                this.failures = 0;
                resolve();
              } else if (frame?.op !== "pong") this.forward(frame);
            }
            check(buffer.length <= 65536);
          } catch { socket.destroy(); }
        });
      });
    });
  }
}
