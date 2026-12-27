import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startDiscovery, tailnet } from "../packages/pack/dist/discovery.js";

const node = (name, port) => ({ host: "127.0.0.1", nodeId: randomBytes(16).toString("hex"), name, port });

test("LAN discovery requires a specific local IPv4 interface and a valid identity", async () => {
  const peer = node("Garden", 30201);
  for (const invalid of [{ host: "0.0.0.0" }, { host: "localhost" }, { host: "203.0.113.1" },
    { port: 0 }, { name: "A\nB" }, { nodeId: "unknown" }]) {
    await assert.rejects(startDiscovery({ ...peer, ...invalid }), /Invalid Pack discovery/);
  }
});

test("two Pasa instances on loopback discover one another on demand without stale peers", async t => {
  const first = node("Garden", 30202);
  const second = node("花园", 30203);
  try {
    const a = await startDiscovery(first);
    t.after(a.close);
    const b = await startDiscovery(second);
    t.after(b.close);
    const query = a.scan();
    assert.equal(a.scan(), query);
    const [fromA, fromB] = await Promise.all([query, b.scan()]);
    // Other tests may also run on this host. Only assert on these two identities.
    const ours = peer => peer.nodeId === first.nodeId || peer.nodeId === second.nodeId;
    assert.deepEqual(fromA.filter(ours), [second]);
    assert.deepEqual(fromB.filter(ours), [first]);
    b.close();
    assert.deepEqual((await a.scan()).filter(ours), []);
    const closing = a.scan();
    a.close();
    assert.deepEqual(await closing, []);
    await assert.rejects(a.scan(), /discovery unavailable/);
  } catch (error) {
    const code = error.cause?.code ?? error.code;
    if (["EACCES", "EPERM", "EADDRNOTAVAIL", "ENETUNREACH", "ENOPROTOOPT", "ENODEV"].includes(code)) {
      t.skip(`Host disabled UDP multicast (${code})`);
    } else throw error;
  }
});

test("Tailscale lists only online device candidates and never exposes CLI output", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-network-fixture-"));
  const path = process.env.PATH;
  t.after(async () => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    await rm(dir, { recursive: true, force: true });
  });
  process.env.PATH = dir; // Never call the machine's real client.
  const fixture = body => writeFile(join(dir, "tailscale"),
    `#!/bin/sh\n[ "$*" = "status --json" ] || exit 1\n${body}\n`, { mode: 0o700 });
  const common = { Online: true, TailscaleIPs: ["100.64.1.2"], HostName: "laptop" };
  const state = {
    BackendState: "Running", Self: { TailscaleIPs: ["fd7a:115c:a1e0::1", "100.64.1.1"] },
    CurrentTailnet: { MagicDNSSuffix: "demo.ts.net" },
    Peer: {
      demo: { ...common, DNSName: "dev.demo.ts.net.", UserID: 321 },
      gone: { ...common, Online: false, TailscaleIPs: ["100.64.1.3"] },
      unrelated: { ...common, TailscaleIPs: ["192.0.2.1"] },
      shared: { ...common, TailscaleIPs: ["100.64.1.4"], DNSName: "other.external.ts.net." },
      self: { ...common, TailscaleIPs: ["100.64.1.1"] },
      workstation: { ...common, TailscaleIPs: ["100.64.1.5"] },
    },
    User: { 321: { LoginName: "hidden@example.invalid" } },
  };
  await fixture(`printf '%s' '${JSON.stringify(state)}'`);
  assert.deepEqual(await tailnet(), { self: "100.64.1.1", peers: [
    { host: "100.64.1.2", name: "dev" }, { host: "100.64.1.5", name: "laptop" },
  ] });
  for (const body of ["echo malformed", "echo private-error >&2; exit 1", 'echo \'{"BackendState":"Stopped"}\'']) {
    await fixture(body);
    await assert.rejects(tailnet(), { message: "Tailscale status unavailable" });
  }
});
