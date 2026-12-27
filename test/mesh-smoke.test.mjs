import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../scripts/mesh-smoke.mjs", import.meta.url));

async function terminal(t, args) {
  const directory = await mkdtemp(join(tmpdir(), "pasa-test-mesh-cli-"));
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: directory, env: { HOME: directory, TMPDIR: directory, PATH: "/usr/bin:/bin" },
  });
  const status = once(child, "close");
  let errors = "";
  child.stderr.on("data", chunk => { errors += chunk; });
  const output = [];
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => { if (!line.startsWith("smoke1.")) output.push(line); });
  t.after(async () => {
    child.kill("SIGTERM");
    await status;
    await rm(directory, { recursive: true, force: true });
  });
  return {
    child, lines, output,
    async done(code) {
      assert.equal((await status)[0], code, errors);
      assert.deepEqual(await readdir(directory), []);
      return errors;
    },
  };
}

for (const route of ["lan", "hub"]) {
  test("Mesh smoke scripts on loopback via " + route, { timeout: 30000 }, async t => {
    const a = await terminal(t, ["receive", route]);
    const [ticket] = await once(a.lines, "line");
    assert.ok(ticket.startsWith("smoke1."));
    const b = await terminal(t, ["send", route]);
    b.child.stdin.end(ticket + "\n");
    const [logA, logB] = await Promise.all([a.done(0), b.done(0)]);
    assert.ok(![logA, logB, ...b.output].some(line => line.includes("smoke1.")));
    assert.match(b.output[0], /^consult [a-f0-9-]{36} counted 2 items$/);
    assert.match(b.output[1], /^worker [a-f0-9-]{36} counted 3 items$/);
    const traces = b.output.slice(0, 2).map(line => line.split(" counted")[0]);
    assert.deepEqual(a.output, [...traces, "PASS receive " + route]);
    assert.equal(b.output[2], "PASS send " + route);
  });
}

test("Mesh smoke script rejects public bindings, changed builds and unexpected peers before pairing", async t => {
  for (const address of ["0.0.0.0", "203.0.113.1"]) {
    await (await terminal(t, ["receive", "lan", address])).done(1);
  }
  const a = await terminal(t, ["receive", "lan"]);
  const [ticket] = await once(a.lines, "line");
  const data = JSON.parse(Buffer.from(ticket.slice(7), "base64url"));
  const b = await terminal(t, ["send", "lan"]);
  b.child.stdin.end("smoke1." + Buffer.from(JSON.stringify({ ...data, build: "other" })).toString("base64url") + "\n");
  assert.match(await b.done(1), /Build mismatch/);
  const c = await terminal(t, ["send", "lan", "127.0.0.2"]);
  c.child.stdin.end(ticket + "\n");
  assert.match(await c.done(1), /Check ticket/);
  a.child.kill("SIGINT");
  assert.match(await a.done(1), /Cancelled/);
});
