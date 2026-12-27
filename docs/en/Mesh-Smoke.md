# Test Mesh between two devices

**English** · [简体中文](../Mesh-Smoke.md) · [Mesh guide](Mesh.md)

Allow **three minutes** for a consultation and a read-only delegation between two personal devices authorized to communicate. A receives requests and B sends them. The [script](../../scripts/mesh-smoke.mjs) launches a fresh `pasa --web` on each device and uses the local console API to pair, send `/job` and check traces. It exercises the real transport, resident PA queue, Worker dispatch and delivery using the offline `fake-echo` model. No model login or IM is required. The script explicitly sets `reply: "allow"` for the temporary invitation so both synthetic replies can go out directly. Regular invitations default to owner review.

## Prepare both devices

- **Offline archive** — Extract the same test archive on each device. With Node.js 22.13+ installed, enter `pasa-mesh-test` and skip the npm steps. Use the same layout on both devices.
- **From source** — Use identical clean source trees in separate directories with Node.js 22.13+ and npm 10+. Copy only source files cleared for sharing. Exclude `.pasa`, credentials, private documents, workspaces, `node_modules` and build outputs. Run the commands below on each device.
- Choose A's existing IPv4 address on a trusted LAN or Tailscale network. B needs access to one temporary TCP port on A. Replace `192.168.1.25` on **both devices** with **A's address**. The script accepts loopback, 10/8, 172.16/12, 192.168/16 and 100.64/10. It rejects public addresses and wildcard bindings. If the network blocks this connection, use the loopback check below. Leave firewalls, port forwarding and network settings unchanged.
- Each console listens only on a random port on `127.0.0.1`. The script uses temporary home directories, databases and workspaces. It leaves existing instances and ports 4173/4174 alone and disables LAN discovery.

```sh
npm ci
npm run build
```

## Choose a route

**Start A first.** Run one of the following commands. For direct connections, only A's Mesh listener binds to the selected address. For the hub route, A starts a temporary registry and relay on that address while both Mesh listeners stay on loopback.

```sh
# Direct LAN or Tailscale
node scripts/mesh-smoke.mjs receive lan 192.168.1.25
# Or use a temporary hub
node scripts/mesh-smoke.mjs receive hub 192.168.1.25
```

**On B, run the matching command.** Transfer the entire line starting with `smoke1.` from A over a trusted private channel. Paste it at the hidden prompt and press Enter. The ticket contains a one-use invitation and, for the hub route, a temporary hub membership code. Keep it out of command arguments, chat history, issue reports, screenshots and public logs.

```sh
node scripts/mesh-smoke.mjs send lan 192.168.1.25
# Or
node scripts/mesh-smoke.mjs send hub 192.168.1.25
```

## Verify the results

Both terminals show a version and build fingerprint. Before connecting, B checks the version, script, sample profile, compiled JavaScript, route and receiver address. If you see `Build mismatch`, rebuild both clean copies of the same source and wait until both builds finish. Avoid rebuilding during the test.

1. For `consult`, A's resident PA replies directly. B shows `counted 2 items`.
2. For `worker`, A's PA dispatches to the default Worker. A checks read-only permission, a successful `mesh.read` and completion. B shows `counted 3 items`.
3. Compare the two trace IDs on A with their counterparts on B. Count a pass only if each pair matches and **both** terminals print `PASS`. Record only the route, version, fingerprint, trace IDs and outcome.

Each grant permits one request. A waits a few seconds for B to collect the receipt and then revokes the grants. Each side closes its temporary instance and deletes its temporary files on normal exit, timeout or **Ctrl+C**. The listener or hub closes when A exits. For another route or a retry, restart both sides with a fresh ticket.

## Try loopback first

Omit the address on both sides to run the commands in separate terminals on `127.0.0.1`. The [automated check](../../test/mesh-smoke.test.mjs) covers both paths, build mismatches and address restrictions.

```sh
node --test test/mesh-smoke.test.mjs
```

Loopback verifies separate processes on one computer. Physical devices, real Tailscale routes and a remote hub need separate verification. See the [Mesh guide](Mesh.md) to test retrieval and approvals with a real model.
