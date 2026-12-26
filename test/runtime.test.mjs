import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { corePlugin, sessionEvent, sessionServiceKey } from "@pasa/core";
import { Kernel, loadConfig } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";
import { testRuntimeProvider } from "@pasa/testkit";
import { runtimeProviderKey } from "@pasa/types";
import { plugin, profile } from "./fixtures.mjs";

for (const runtime of [echoRuntimePlugin, streamRuntimePlugin]) {
  testRuntimeProvider(runtime.manifest.id, async (t) => {
    const kernel = new Kernel([runtime]);
    t.after(() => kernel.stop());
    await kernel.start(profile(runtime.manifest.id));
    return kernel.get(runtimeProviderKey);
  });
}

test("the same Core and observer use either runtime through configuration", async (t) => {
  const delivered = [];
  const observer = plugin("observer", {
    requires: { services: { [sessionServiceKey]: "^1.0.0" } },
    setup(ctx) {
      ctx.on(sessionEvent, (record) => { delivered.push(record); });
    },
  });
  const kernel = new Kernel([corePlugin, echoRuntimePlugin, streamRuntimePlugin, observer], {
    requiredPlugins: ["core"],
  });
  t.after(() => kernel.stop());
  let previousTurn;
  for (const [configFile, expected] of [["echo", "echo: hello"], ["stream", "stream: HELLO"]]) {
    const config = await loadConfig(new URL(`../examples/${configFile}.json`, import.meta.url));
    const report = await kernel.start({ ...config, plugins: [{ id: "observer" }, ...config.plugins] });
    assert.deepEqual(report.activePlugins, [`runtime-fake-${configFile}`, "core", "observer"]);
    const session = kernel.get(sessionServiceKey);
    const events = await session.runTurn("hello");
    const actual = events.filter(({ type }) => type === "text").map(({ text }) => text).join("");
    assert.equal(actual, expected);
    assert.deepEqual(events.at(-1), { type: "completed" });
    assert.deepEqual(delivered.map(({ event }) => event), events);
    const turnId = delivered[0].turnId;
    assert.ok(turnId);
    assert.notEqual(turnId, previousTurn);
    assert.ok(delivered.every((entry) => entry.turnId === turnId));
    previousTurn = turnId;
    delivered.length = 0;
    await kernel.stop();
    await assert.rejects(session.runTurn("after unload"), { name: "AbortError" });
  }
});

test("stopping the stream runtime cancels a pending timer and closes open sessions", { timeout: 1_500 }, async (t) => {
  const kernel = new Kernel([streamRuntimePlugin]);
  t.after(() => kernel.stop());
  await kernel.start(profile({ id: "runtime-fake-stream", config: { delayMs: 5_000 } }));
  const runtime = kernel.get(runtimeProviderKey);
  const session = await runtime.open();
  const turn = { id: "one", text: "hi" };
  const iterator = session.send(turn)[Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, { type: "text", text: "stream: " });
  const pending = iterator.next();
  await setImmediate();
  await kernel.stop();
  assert.deepEqual(await pending, { value: { type: "interrupted" }, done: false });
  assert.equal((await iterator.next()).done, true);
  assert.equal(await runtime.detect(), null);
  await assert.rejects(session.send(turn)[Symbol.asyncIterator]().next(), /closed/);
});

test("Core shutdown interrupts an active turn before unloading its runtime dependency", { timeout: 1_500 }, async (t) => {
  const firstEvent = Promise.withResolvers();
  const observer = plugin("observer", {
    requires: { services: { [sessionServiceKey]: "^1.0.0" } },
    setup(ctx) {
      ctx.on(sessionEvent, () => { firstEvent.resolve(); });
    },
  });
  const kernel = new Kernel([corePlugin, streamRuntimePlugin, observer]);
  t.after(() => kernel.stop());
  await kernel.start(profile("observer", { id: "runtime-fake-stream", config: { delayMs: 5_000 } }, "core"));
  const turn = kernel.get(sessionServiceKey).runTurn("hi");
  const cancelled = assert.rejects(turn, { name: "AbortError" });
  await firstEvent.promise;
  await kernel.stop();
  await cancelled;
});

test("Core startup fails when the selected runtime cannot be detected", async () => {
  let stopped = false;
  const unavailable = plugin("unavailable-runtime", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.onDispose(() => { stopped = true; });
      ctx.provide(runtimeProviderKey, {
        async detect() { return null; },
        async open() { assert.fail("Unavailable runtime should not open"); },
      });
    },
  });
  const kernel = new Kernel([corePlugin, unavailable]);
  await assert.rejects(kernel.start(profile("core", "unavailable-runtime")), (error) => {
    assert.match(error.cause.message, /Configured runtime is unavailable/);
    return true;
  });
  assert.ok(stopped);
});

test("a session release error preserves the completed response", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const runtime = plugin("release-error", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        async detect() { return { resume: false, interrupt: false }; },
        async open() {
          return {
            id: "local",
            async *send() {
              yield { type: "text", text: "result" };
              yield { type: "completed" };
            },
            async close() { throw new Error("unsubscribe failed"); },
          };
        },
      });
    },
  });
  const kernel = new Kernel([corePlugin, runtime]);
  t.after(() => kernel.stop());
  await kernel.start(profile("core", "release-error"));
  const events = await kernel.get(sessionServiceKey).runTurn("test");
  assert.deepEqual(events, [{ type: "text", text: "result" }, { type: "completed" }]);
  assert.equal(warnings.mock.callCount(), 1);
});
