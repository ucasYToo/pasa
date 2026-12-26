import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { stopService } from "../packages/cli/dist/stop.js";

const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));
const identity = { service: "pasa", instanceId: "original", stopping: false };

async function listen(t, handle) {
  const server = createServer(handle);
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return ["--port", String(server.address().port)];
}

test("stop rejects invalid targets, unrelated listeners and redirects without sending a stop request", async t => {
  for (const value of ["0", "-1", "1e4", "8080/path", "65536", ""]) {
    await assert.rejects(stopService(["--port", value]), /--port/);
  }
  await assert.rejects(stopService(["--port"]), /--port/);
  let calls = 0;
  const args = await listen(t, (req, res) => {
    calls++;
    if (calls === 1) res.writeHead(302, { Location: "/" }).end();
    else res.end(JSON.stringify({ ...identity, service: "unrelated" }));
  });
  await assert.rejects(stopService(args), /verify Pasa/);
  await assert.rejects(stopService(args), /Check port/);
  assert.equal(calls, 2);
});

test("stop verifies the original instance, never retries a rejected request or targets a replacement", async t => {
  let replacement = false, accepted = false;
  const posts = [];
  const args = await listen(t, async (req, res) => {
    if (req.method === "GET") {
      res.end(JSON.stringify(replacement ? { ...identity, instanceId: "replacement" } : identity));
      return;
    }
    let body = "";
    for await (const part of req) body += part;
    posts.push([req.url, req.headers.origin, req.headers["content-type"], JSON.parse(body)]);
    if (!accepted) res.writeHead(409).end(JSON.stringify({ error: "Busy" }));
    else {
      replacement = true;
      res.writeHead(202).end(JSON.stringify({ stopping: true }));
    }
  });
  await assert.rejects(stopService(args), /declined.*Busy/);
  accepted = true;
  await assert.rejects(stopService(args), /still in use/);
  const expected = ["/api/stop", "http://127.0.0.1:" + args[1], "application/json", { instanceId: "original" }];
  assert.deepEqual(posts, [expected, expected]);
});

test("stop waits for an in-progress shutdown without posting twice", async t => {
  const methods = [];
  const args = await listen(t, function (req, res) {
    methods.push(req.method);
    res.end(JSON.stringify({ ...identity, stopping: true }));
    if (methods.length === 2) this.close();
  });
  assert.match(await stopService(args), /Pasa stopped/);
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("CLI help lists stop in both languages and stop closes an isolated demo", { timeout: 20000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-stop-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, PATH: "/usr/bin:/bin" };
  const run = async (...args) => (await promisify(execFile)(process.execPath, [entry, ...args], { cwd, env, signal: t.signal })).stdout;
  assert.match(await run("--help"), /pasa stop .*4173/);
  assert.match(await run("stop", "--help", "zh"), /pasa stop .*停止/);
  const child = spawn(process.execPath, [entry, "--demo"], { cwd, env, signal: t.signal });
  const done = once(child, "exit");
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const output = createInterface({ input: child.stdout });
  const { value } = await output[Symbol.asyncIterator]().next();
  assert.match(value, /^Pasa · http:\/\/127\.0\.0\.1:\d+$/);
  const { port } = new URL(value.split(" ").at(-1));
  assert.notEqual(port, "4173");
  assert.match(await run("stop", "--port", port), /Pasa stopped/);
  assert.equal((await done)[0], 0);
  assert.match(await run("stop", "--port", port), /No service/);
});
