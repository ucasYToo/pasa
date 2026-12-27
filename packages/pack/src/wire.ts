import { constants } from "node:crypto";
import { once } from "node:events";
import { BlockList, isIPv4, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { networkInterfaces } from "node:os";
import { createServer, connect, type TLSSocket } from "node:tls";

const messages = {
  hubMismatch: "请先加入与对方相同的注册中心。",
  rejected: "接收方拒绝了本次委托。",
  invalid: "请检查 Mesh 名称、地址、端口或邀请码。",
  offline: "对方暂时无法连接，请检查节点地址、端口和网络。",
  denied: "邀请或授权不可用，请确认身份或重新配对。",
  busy: "节点正在处理其他委托，请稍后再试。",
  quota: "对方授权的次数已用完，请向对方申请新的邀请。",
  expired: "邀请或授权已过期。",
  unavailable: "当前节点或运行时不支持这项操作。",
  conflict: "地址、配对或任务与现有记录冲突。",
};
export class PackError extends Error {
  constructor(readonly errorCode: keyof typeof messages) { super(messages[errorCode]); }
}
export function check(ok: unknown, code: keyof typeof messages = "invalid"): asserts ok {
  if (!ok) throw new PackError(code);
}
const ranges = new BlockList();
for (const [host, bits] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12],
  ["192.168.0.0", 16], ["100.64.0.0", 10]] as const) ranges.addSubnet(host, bits);

export function privateIP(value: unknown): value is string {
  return typeof value === "string" && isIPv4(value) && ranges.check(value);
}
export function addresses() {
  return [...new Set(["127.0.0.1", ...Object.values(networkInterfaces()).flatMap(items =>
    (items ?? []).map(i => i.address).filter(privateIP))])];
}

export type Frame = Record<string, unknown>;
export interface Credential { id: string; secret: string }
export interface Destination extends Credential { host: string; port: number }

// Each connection carries one request and one response. TLS 1.3 authenticates
// both ends with a random 256-bit key. No certificate fallback or early data.
export const tlsOptions = {
  minVersion: "TLSv1.3", maxVersion: "TLSv1.3", ciphers: "TLS_AES_128_GCM_SHA256",
  secureOptions: constants.SSL_OP_NO_TICKET,
} as const;

function read(socket: TLSSocket, receive: (packet: Frame) => void) {
  socket.setTimeout(5000, () => socket.destroy());
  let buffer = "";
  socket.setEncoding("utf8");
  function chunk(part: string) {
    buffer += part;
    if (buffer.length > 128_000) return void socket.destroy();
    if (!buffer.includes("\n")) return;
    socket.off("data", chunk);
    try {
      const packet = JSON.parse(buffer);
      check(packet && typeof packet === "object" && !Array.isArray(packet));
      receive(packet);
    } catch { socket.destroy(); }
  }
  socket.on("data", chunk);
}

type Lookup = (id: string) => Credential | undefined;
type Receive = (grant: Credential, packet: Frame) => Frame;

function receiver(lookup: Lookup, receive: Receive) {
  const sessions = new WeakMap<TLSSocket, Credential>();
  return createServer({
    ...tlsOptions, handshakeTimeout: 4500,
    pskCallback(socket, identity) {
      const grant = lookup(identity);
      if (!grant) return null;
      sessions.set(socket, { id: grant.id, secret: grant.secret });
      return Buffer.from(grant.secret, "base64url");
    },
  }, socket => {
    socket.on("error", () => socket.destroy());
    const credential = sessions.get(socket);
    if (!credential || !socket.isSessionReused()) return void socket.destroy();
    read(socket, packet => {
      try {
        // A one-use invitation may already have been redeemed by a parallel connection.
        check(lookup(credential.id)?.secret === credential.secret, "denied");
        socket.end(JSON.stringify(receive(credential, packet)) + "\n");
      } catch (e) {
        socket.end(JSON.stringify({ error: e instanceof PackError ? e.errorCode : "unavailable" }) + "\n");
      }
    });
  });
}

// The relay supplies a bidirectional stream of TLS records, never an address
// to dial. Reuse the same PSK handshake and single-request parser on both paths.
export function acceptStream(stream: Duplex, lookup: Lookup, receive: Receive) {
  receiver(lookup, receive).emit("connection", stream);
}

export async function listen(host: string, port: number, lookup: Lookup, receive: Receive) {
  const connections = new Set<Socket>();
  const server = receiver(lookup, receive);
  server.maxConnections = 32;
  server.on("connection", socket => {
    if (!privateIP(socket.remoteAddress)) return void socket.destroy();
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  server.listen({ host, port, exclusive: true });
  await once(server, "listening").catch(() => { throw new PackError("conflict"); });
  const address = server.address();
  check(address && typeof address !== "string");
  return {
    port: address.port,
    async close() {
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      for (const s of connections) s.destroy();
      await closed;
    },
  };
}

export function exchange(to: Destination, packet: Frame, signal?: AbortSignal): Promise<Frame> {
  check(privateIP(to.host) && Number.isInteger(to.port) && to.port > 0 && to.port <= 65535);
  return exchangeOver(dial(to), packet, signal);
}

export function dial(to: Destination | (Credential & { socket: Duplex })) {
  return connect({
    ...tlsOptions, ...("socket" in to ? { socket: to.socket } : { host: to.host, port: to.port }),
    rejectUnauthorized: true,
    checkServerIdentity: () => undefined, // The PSK authenticates the peer independently of its IP.
    pskCallback: () => ({ identity: to.id, psk: Buffer.from(to.secret, "base64url") }),
  });
}

export const authenticated = (socket: TLSSocket) =>
  socket.authorized && socket.isSessionReused() && !socket.getPeerCertificate()?.raw;

export function exchangeOver(socket: TLSSocket, packet: Frame, signal?: AbortSignal): Promise<Frame> {
  return new Promise((resolve, reject) => {
    const close = () => socket.destroy();
    const deadline = setTimeout(close, 5000);
    socket.once("error", (error: NodeJS.ErrnoException) => {
      reject(new PackError(error.code?.startsWith("ERR_SSL") ? "denied" : "offline"));
    });
    socket.once("close", () => {
      clearTimeout(deadline);
      signal?.removeEventListener("abort", close);
      reject(new PackError("offline"));
    });
    if (signal?.aborted) return void close();
    signal?.addEventListener("abort", close, { once: true });
    socket.once("secureConnect", () => {
      if (!authenticated(socket)) return void close();
      socket.write(JSON.stringify(packet) + "\n");
      read(socket, reply => {
        if (typeof reply.error === "string") reject(new PackError(
          Object.hasOwn(messages, reply.error) ? reply.error as keyof typeof messages : "denied"));
        else resolve(reply);
        close();
      });
    });
  });
}
