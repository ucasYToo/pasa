import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";

// Discovery is advisory. Neither a LAN response nor a tailnet device grants access.
export interface Candidate { host: string; port: number; nodeId: string; name: string }
const group = "239.255.77.83";
const port = 43937;
const protocol = "pasa-pack/1 ";

function validPeer(peer: Candidate): boolean {
  return typeof peer?.nodeId === "string" && /^[a-f0-9]{32}$/.test(peer.nodeId) &&
    typeof peer.name === "string" && !!peer.name.trim() && peer.name.length <= 48 &&
    !/[\x00-\x1f\x7f-\x9f]/.test(peer.name) &&
    Number.isInteger(peer.port) && peer.port > 0 && peer.port <= 65535;
}

export async function startDiscovery(options: Candidate) {
  const { host, name, nodeId } = options;
  const iface = Object.values(networkInterfaces()).flat().find(addr => addr?.address === host);
  if (!validPeer(options) || !isIPv4(host) || !iface?.cidr) throw new Error("Invalid Pack discovery interface or identity");
  const subnet = new BlockList();
  subnet.addSubnet(host, Number(iface.cidr.split("/")[1]));

  // The listener shares the multicast port. An interface-bound socket sends
  // queries and receives unicast answers, even for two nodes on the same host.
  const listener = createSocket({ type: "udp4", reuseAddr: true });
  const sender = createSocket("udp4");
  let stopped = false;
  function close() {
    if (stopped) return;
    stopped = true;
    for (const socket of [listener, sender]) {
      try { socket.close(); } catch { /* startup may have failed before bind */ }
    }
  }
  try {
    await once(listener.bind(port, group), "listening");
    listener.addMembership(group, host);
    await once(sender.bind(0, host), "listening");
    sender.setMulticastInterface(host);
    sender.setMulticastTTL(1);
    sender.setMulticastLoopback(true);
  } catch (cause) {
    close();
    throw new Error("Pack LAN discovery unavailable", { cause });
  }
  listener.unref().on("error", close);
  sender.unref().on("error", close);

  const localPort = sender.address().port;
  let windowStart = 0, replies = 0;
  listener.on("message", (data, from) => {
    if (stopped || data.length !== protocol.length + 24 || !subnet.check(from.address) ||
        from.port < 1024 || (from.address === host && from.port === localPort)) return;
    const query = data.toString();
    const nonce = query.slice(protocol.length);
    if (!query.startsWith(protocol) || !/^[a-f0-9]{24}$/.test(nonce)) return;
    const now = Date.now();
    if (now - windowStart >= 1000) { windowStart = now; replies = 0; }
    if (++replies > 32) return;
    const reply = JSON.stringify({ nonce, nodeId, name, port: options.port });
    sender.send(reply, from.port, from.address, () => {}); // A departed querier is harmless.
  });

  let pending: Promise<Candidate[]> | undefined;
  function scan(): Promise<Candidate[]> {
    if (stopped) return Promise.reject(new Error("Pack LAN discovery unavailable"));
    if (pending) return pending;
    pending = new Promise<Candidate[]>((resolve, reject) => {
      const nonce = randomBytes(12).toString("hex");
      const found = new Map<string, Candidate>();
      function collect(data: Buffer, from: { address: string }) {
        if (data.length > 512 || !subnet.check(from.address) || found.size >= 128) return;
        let peer: Candidate & { nonce: string };
        try { peer = JSON.parse(data.toString()); } catch { return; }
        if (!validPeer(peer) || peer.nonce !== nonce || peer.nodeId === nodeId) return;
        found.set(peer.nodeId, { host: from.address, port: peer.port, name: peer.name, nodeId: peer.nodeId });
      }
      function finish(error?: Error) {
        clearTimeout(timer);
        sender.off("message", collect).off("close", finish);
        if (error) reject(new Error("Pack LAN discovery unavailable", { cause: error }));
        else resolve(stopped ? [] : [...found.values()]);
      }
      const timer = setTimeout(finish, 600);
      sender.on("message", collect).once("close", finish);
      sender.send(protocol + nonce, port, group, error => { if (error) finish(error); });
    }).finally(() => { pending = undefined; });
    return pending;
  }
  return { scan, close };
}

interface Device {
  TailscaleIPs?: string[];
  HostName?: string;
  DNSName?: string;
  Online?: boolean;
  InNetworkMap?: boolean;
  AltSharerUserID?: number;
}

const tailAddresses = new BlockList();
tailAddresses.addSubnet("100.64.0.0", 10);

function address(device?: Device) {
  return device?.TailscaleIPs?.find(ip => typeof ip === "string" && isIPv4(ip) && tailAddresses.check(ip));
}

// Only read the local CLI on request. Never multicast or probe devices on a tailnet.
export async function tailnet(): Promise<{ self?: string; peers: { host: string; name: string }[] }> {
  try {
    const { stdout } = await promisify(execFile)("tailscale", ["status", "--json"], {
      timeout: 3000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
    const state = JSON.parse(stdout);
    if (state.BackendState !== "Running") throw new Error();
    const self = address(state.Self) ?? address(state);
    const suffix = (state.CurrentTailnet?.MagicDNSSuffix ?? state.MagicDNSSuffix)?.replace(/\.$/, "");
    const peers = new Map<string, string>();
    for (const device of Object.values<Device>(state.Peer ?? {})) {
      if (device?.Online !== true || device.InNetworkMap === false || device.AltSharerUserID) continue;
      const host = address(device);
      if (!host || host === self) continue;
      const dns = device.DNSName?.replace(/\.$/, "");
      if (suffix && dns && !dns.endsWith("." + suffix)) continue;
      const label = dns?.split(".")[0] || device.HostName;
      const safe = typeof label === "string" && /^[\p{L}\p{N}_. -]{1,64}$/u.test(label);
      peers.set(host, safe ? label : host);
    }
    return { ...(self && { self }), peers: Array.from(peers, ([host, name]) => ({ host, name })) };
  } catch {
    // Tailscale diagnostics can include private device names and login URLs.
    throw new Error("Tailscale status unavailable");
  }
}
