import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { connect as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { connect } from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseHubCode } from "../packages/pack/dist/hub-code.js";
import { HubClient } from "../packages/pack/dist/hub-client.js";
import { startHub } from "../packages/pack/dist/hub-server.js";
import { acceptStream, tlsOptions } from "../packages/pack/dist/wire.js";

const host = "127.0.0.1";
const token = () => randomBytes(16).toString("hex");
const identity = () => ({ id: token(), secret: randomBytes(32).toString("base64url") });
const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));

async function server(t) {
  const config = { host, port: 0, ...identity() };
  const hub = await startHub(config);
  t.after(() => hub.close());
  return { ...config, ...hub };
}

async function client(t, { host, port, id, secret }) {
  const socket = connect({
    ...tlsOptions, host, port, checkServerIdentity: () => undefined,
    pskCallback: () => ({ identity: id, psk: Buffer.from(secret, "base64url") }),
  });
  const closed = new Promise(resolve => socket.once("close", resolve));
  socket.on("error", () => socket.destroy());
  t.after(() => { socket.destroy(); });
  await once(socket, "secureConnect");
  assert.ok(socket.authorized && socket.isSessionReused());
  const frames = createInterface({ input: socket });
  frames.on("error", () => frames.close());
  const lines = frames[Symbol.asyncIterator]();
  return {
    socket, closed,
    send(...packets) { socket.write(packets.map(packet => JSON.stringify(packet) + "\n").join("")); },
    async next() { return JSON.parse((await lines.next()).value); },
  };
}

test("Hub multiplexes fragmented replies and recycles streams across repeated exchanges", { timeout: 15000 }, async t => {
  const hub = await server(t);
  const target = { nodeId: token(), name: "Receiver" };
  const grant = identity();
  const receiver = new HubClient(hub, target, (_, stream) => {
    acceptStream(stream, id => id === grant.id ? grant : undefined, (_, packet) => packet);
  });
  const sender = new HubClient(hub, { nodeId: token(), name: "Sender" }, () => assert.fail("Unexpected reverse tunnel"));
  t.after(() => { sender.close(); receiver.close(); });
  await receiver.connect();
  await sender.connect();
  // Exceed the 32 simultaneous streams limit in batches, with replies larger
  // than a single relay frame. Each response must stay on its own stream.
  for (let batch = 0; batch < 12; batch++) {
    await Promise.all(Array.from({ length: 4 }, async (_, index) => {
      const seq = batch * 4 + index;
      const body = "测试".repeat(10000) + seq;
      const reply = await sender.exchange({ ...grant, nodeId: target.nodeId }, { seq, body });
      assert.equal(reply.seq, seq);
      assert.ok(reply.body === body);
    }));
  }
});

test("Hub lists live peers, rejects duplicate registrations and relays only addressed fields", { timeout: 12000 }, async t => {
  const hub = await server(t);
  const a = await client(t, hub), b = await client(t, hub), duplicate = await client(t, hub);
  const alice = { nodeId: token(), name: "文案" }, bob = { nodeId: token(), name: "Bird" };
  const registration = Buffer.from(JSON.stringify({ op: "register", ...alice, hidden: "omit" }) + "\n");
  const cut = registration.indexOf("文") + 1;
  a.socket.write(registration.subarray(0, cut));
  a.socket.write(registration.subarray(cut));
  assert.deepEqual(await a.next(), { op: "nodes", nodes: [alice] });
  b.send({ op: "register", ...bob }, { op: "ping" });
  for (const peer of [a, b]) assert.deepEqual(await peer.next(), { op: "nodes", nodes: [alice, bob] });
  assert.deepEqual(await b.next(), { op: "pong" });
  duplicate.send({ op: "register", ...alice }, { op: "ping" });
  assert.deepEqual(await duplicate.next(), { op: "conflict" });
  await duplicate.closed;

  const id = token(), to = bob.nodeId, from = alice.nodeId;
  const data = randomBytes(32768).toString("base64");
  a.send({ op: "open", from: token(), id, to, address: "not used" }, { op: "data", id, to, data, extra: "omit" });
  assert.deepEqual(await b.next(), { op: "open", from, id });
  assert.deepEqual(await b.next(), { op: "data", from, id, data });
  b.send({ op: "close", from: token(), id, to: alice.nodeId });
  assert.deepEqual(await a.next(), { op: "close", from: bob.nodeId, id });

  b.socket.destroy();
  assert.deepEqual(await a.next(), { op: "nodes", nodes: [alice] });
  a.send({ op: "open", id, to }, { op: "data", id, to, data }, { op: "close", id, to }, { op: "ping" });
  for (let n = 0; n < 2; n++) assert.deepEqual(await a.next(), { op: "close", from: bob.nodeId, id });
  assert.deepEqual(await a.next(), { op: "pong" });
});

test("Hub requires PSK membership, registration and bounded, valid frames", { timeout: 12000 }, async t => {
  const hub = await server(t);
  await assert.rejects(client(t, { ...hub, id: token() }));
  await assert.rejects(client(t, { ...hub, secret: identity().secret }));
  const register = { op: "register", name: "Oak", nodeId: token() };
  for (const packet of [{ op: "ping" }, { ...register, name: " " }, { ...register, name: "a\tb" },
    { ...register, name: "x".repeat(49) }, { ...register, nodeId: "bad" }]) {
    const c = await client(t, hub);
    c.send(packet);
    await c.closed;
  }
  const stream = { op: "data", id: token(), to: token(), data: "YQ==" };
  for (const chunk of [
    "x".repeat(65537), "{bad json}\n", Buffer.from([0xff, 10]), "null\n",
    ...[register, { ...stream, op: "unknown" }, { ...stream, to: "example.invalid" }, { ...stream, id: "bad" },
      { ...stream, data: "!!!!" }, { ...stream, data: randomBytes(32769).toString("base64") }]
      .map(packet => JSON.stringify(packet) + "\n"),
  ]) {
    const c = await client(t, hub);
    c.send(register);
    assert.equal((await c.next()).op, "nodes");
    c.socket.write(chunk);
    await c.closed;
  }
  const idle = tcp({ host, port: hub.port });
  idle.on("error", () => idle.destroy());
  const done = new Promise(resolve => idle.once("close", resolve));
  await once(idle, "connect");
  await hub.close();
  await done;
});

async function directory(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-hub-cli-"));
  const env = { HOME: cwd, PATH: process.env.PATH, NODE_NO_WARNINGS: "1" };
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = (...args) => promisify(execFile)(process.execPath, [entry, "hub", ...args], { cwd, env, timeout: 8000 });
  const run = async () => {
    const proc = spawn(process.execPath, [entry, "hub", "--host", host, "--port", "0"], { cwd, env });
    t.after(() => { if (proc.exitCode === null) proc.kill("SIGKILL"); });
    const done = once(proc, "close");
    let stdout = "", stderr = "";
    proc.stdout.on("data", chunk => { stdout += chunk; });
    proc.stderr.on("data", chunk => { stderr += chunk; });
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const { value } = await lines.next();
    assert.match(value, /^Pasa Hub · 127\.0\.0\.1:\d+$/, stderr);
    return {
      port: Number(value.split(":").at(-1)),
      async stop(signal) {
        proc.kill(signal);
        assert.deepEqual(await done, [0, null]);
        assert.equal(stdout, value + "\n");
        assert.equal(stderr, "");
      },
    };
  };
  return { cwd, cli, run, path: join(cwd, ".pasa", "pack-hub.json") };
}

test("Hub CLI creates one private identity across concurrent starts and prints codes only on request", { timeout: 30000 }, async t => {
  const { cwd, path, cli, run } = await directory(t);
  await assert.rejects(cli("code", "hub.example"), /Start pasa hub/);
  assert.deepEqual(await readdir(cwd), []);
  const [first, second] = await Promise.all([run(), run()]);
  assert.notEqual(first.port, second.port);
  assert.deepEqual(await readdir(join(cwd, ".pasa")), ["pack-hub.json"]);
  if (process.platform !== "win32") {
    assert.equal((await stat(join(cwd, ".pasa"))).mode & 0o777, 0o700);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  const credentials = JSON.parse(await readFile(path, "utf8"));
  assert.match(credentials.id, /^[a-f0-9]{32}$/);
  assert.match(credentials.secret, /^[\w-]{43}$/);
  for (const instance of [first, second]) {
    const peer = await client(t, { ...credentials, host, port: instance.port });
    peer.send({ op: "register", name: "Bird", nodeId: token() });
    assert.equal((await peer.next()).op, "nodes");
  }
  const code = (await cli("code", host + ":" + first.port)).stdout;
  assert.match(code, /^pasahub1\.[\w-]+\n$/);
  assert.deepEqual(parseHubCode(code.trim()), { ...credentials, host, port: first.port });
  await first.stop("SIGINT");
  await second.stop("SIGTERM");
  const fallback = parseHubCode((await cli("code", "hub.example")).stdout.trim());
  assert.deepEqual(fallback, { ...credentials, host: "hub.example", port: 43940 });
  await assert.rejects(cli("code", "0.0.0.0"), /Use pasa hub/);
});

test("Hub CLI rejects bad args and damaged credentials without printing or replacing them", { timeout: 20000 }, async t => {
  const { cli, cwd, path } = await directory(t);
  assert.match((await cli("--help")).stdout, /pasa hub code/);
  assert.match((await cli("--help", "zh")).stdout, /加入码/);
  await assert.rejects(cli("--port", "65536"), /Use pasa hub/);
  await assert.rejects(cli("code", "hub.example:0"), /Use pasa hub/);
  await mkdir(join(cwd, ".pasa"), { mode: 0o700 });
  const damaged = '{"secret":"sensitive-test-string"';
  await writeFile(path, damaged, { mode: 0o600 });
  for (const args of [["--port", "0"], ["code", "hub.example"]]) {
    await assert.rejects(cli(...args), error =>
      error.code === 1 && !error.stdout && /pack-hub.json/.test(error.stderr) && !error.stderr.includes("sensitive-test-string"));
    assert.equal(await readFile(path, "utf8"), damaged);
  }
});

test("Hub leaves existing directory permissions alone and rejects exposed key files", {
  skip: process.platform === "win32", timeout: 12000,
}, async t => {
  const { cwd, path, cli, run } = await directory(t);
  const dir = join(cwd, ".pasa");
  await mkdir(dir);
  await chmod(dir, 0o750);
  await (await run()).stop("SIGTERM");
  assert.equal((await stat(dir)).mode & 0o777, 0o750);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await chmod(path, 0o644);
  await assert.rejects(cli("code", host), error => error.code === 1 && !error.stdout);
});
