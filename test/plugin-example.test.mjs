import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { corePlugin, sessionServiceKey } from "@pasa/core";
import { Kernel, loadConfig } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";
import { definePlugin } from "@pasa/types";
import { counterKey, counterPlugin, createReporter } from "../examples/plugins/counter.mjs";

const profile = () => loadConfig(new URL("../examples/plugins/profile.json", import.meta.url));

test("the documented offline plugin example runs against Core and prints only aggregate counts", async () => {
  const entry = fileURLToPath(new URL("../examples/plugins/run.mjs", import.meta.url));
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [entry]);
  assert.equal(stderr, "");
  assert.deepEqual(stdout.trim().split(/\r?\n/), [
    "Started: runtime-fake-echo -> core -> example-counter -> example-reporter",
    "Milestone: 2",
    "Completed turns: 3",
    "Final total: 3",
  ]);
});

test("one event per milestone, independent of streamed chunks and prior activations", async t => {
  const lines = [];
  const reporter = createReporter(line => lines.push(line));
  const kernel = new Kernel([reporter, counterPlugin, corePlugin, echoRuntimePlugin, streamRuntimePlugin]);
  t.after(() => kernel.stop());
  for (const runtime of ["runtime-fake-echo", "runtime-fake-stream"]) {
    const config = await profile();
    config.plugins.find(p => p.id === "runtime-fake-echo").id = runtime;
    config.plugins.find(p => p.id === "example-counter").config.every = 1;
    const { activePlugins } = await kernel.start(config);
    assert.deepEqual(activePlugins, [runtime, "core", "example-counter", "example-reporter"]);
    const counter = kernel.get(counterKey);
    assert.equal(counter.read(), 0);
    const sessions = kernel.get(sessionServiceKey);
    await assert.rejects(sessions.runTurn("cancelled", AbortSignal.abort()), { name: "AbortError" });
    await sessions.runTurn("fictional input");
    assert.equal(counter.read(), 1);
    assert.deepEqual(lines, ["Milestone: 1"]);
    await kernel.stop();
    assert.deepEqual(lines.splice(0), ["Milestone: 1", "Final total: 1"]);
    assert.equal(kernel.has(counterKey), false);
    assert.throws(() => counter.read(), /closed/);
  }
});

test("an invalid counter config or missing provider prevents startup, even for an optional reporter", async () => {
  const kernel = new Kernel([corePlugin, echoRuntimePlugin, counterPlugin, createReporter(assert.fail)]);
  const config = await profile();
  const counter = config.plugins.find(p => p.id === "example-counter");
  counter.optional = true;
  counter.config.every = 0;
  await assert.rejects(kernel.start(config), error => {
    assert.match(error.message, /Invalid configuration for plugin "example-counter"/);
    assert.match(error.cause.message, /positive integer/);
    return true;
  });
  counter.enabled = false;
  config.plugins.find(p => p.id === "example-reporter").optional = true;
  await assert.rejects(kernel.start(config), /requires missing service "example.completed-turns"/);
  assert.equal(kernel.has(counterKey), false);
});

test("failed setup rolls back the reporter before the counter and the same Kernel can start again", async t => {
  const lines = [];
  let rolledBack;
  const broken = definePlugin({
    manifest: {
      id: "broken-example", version: "1.0.0", apiVersion: "^1.0.0",
      requires: { plugins: { "example-reporter": "^1.0.0" }, services: { [counterKey]: "^1.0.0" } },
    },
    setup(ctx) {
      rolledBack = ctx.get(counterKey);
      ctx.onDispose(() => { lines.push("Rollback"); });
      throw new Error("deliberate setup failure");
    },
  });
  const kernel = new Kernel([broken, counterPlugin, corePlugin, echoRuntimePlugin, createReporter(line => lines.push(line))]);
  t.after(() => kernel.stop());
  const config = await profile();
  await assert.rejects(kernel.start({ ...config, plugins: [{ id: "broken-example" }, ...config.plugins] }),
    /Setup failed for plugin "broken-example"/);
  assert.deepEqual(lines.splice(0), ["Rollback", "Final total: 0"]);
  assert.throws(() => rolledBack.read(), /closed/);
  await kernel.start(config);
  const sessions = kernel.get(sessionServiceKey);
  await sessions.runTurn("a");
  await sessions.runTurn("b");
  assert.deepEqual(lines, ["Milestone: 2"]);
});
