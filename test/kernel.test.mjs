import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { createServiceKey, defineEvent } from "@pasa/types";
import { plugin, profile } from "./fixtures.mjs";

const valueKey = createServiceKey("test.value");
const event = defineEvent("test.changed", 1);

test("service and plugin dependencies activate before consumers and unload in reverse", async () => {
  const calls = [];
  const base = plugin("base", {
    version: "1.4.0",
    provides: { [valueKey]: "2.1.0" },
    setup(ctx) {
      calls.push("base");
      ctx.provide(valueKey, 42);
      ctx.onDispose(() => { calls.push("-base"); });
    },
  });
  const middle = plugin("middle", {
    requires: { plugins: { base: ">=1.2 <2" } },
    setup(ctx) {
      calls.push("middle");
      ctx.onDispose(() => { calls.push("-middle"); });
    },
  });
  const consumer = plugin("consumer", {
    requires: { plugins: { middle: "1.x" }, services: { [valueKey]: "^2.0.0" } },
    setup(ctx) {
      calls.push("consumer");
      assert.equal(ctx.get(valueKey), 42);
      ctx.onDispose(() => {
        assert.equal(ctx.get(valueKey), 42);
        calls.push("-consumer:first");
      });
      ctx.onDispose(async () => {
        await Promise.resolve();
        calls.push("-consumer:last");
      });
    },
  });

  const kernel = new Kernel([base, middle, consumer]);
  const report = await kernel.start(profile("consumer", "middle", "base"));
  assert.deepEqual(report, { activePlugins: ["base", "middle", "consumer"], skippedPlugins: [] });
  assert.equal(kernel.get(valueKey), 42);
  await kernel.stop();
  await kernel.stop();
  assert.deepEqual(calls, ["base", "middle", "consumer", "-consumer:last", "-consumer:first", "-middle", "-base"]);
  assert.throws(() => kernel.get(valueKey), /idle/);
});

const invalidPlans = [
  {
    name: "unsupported kernel API",
    extra: [plugin("target", { apiVersion: "^2.0.0" })],
    config: profile("probe", "target"),
    error: /requires plugin API/,
  },
  {
    name: "unregistered enabled plugin",
    extra: [],
    config: profile("probe", "target"),
    error: /not in the catalog/,
  },
  {
    name: "missing plugin dependency",
    extra: [plugin("target", { requires: { plugins: { missing: "^1.0.0" } } })],
    config: profile("probe", "target"),
    error: /missing plugin "missing"/,
  },
  {
    name: "missing service dependency",
    extra: [plugin("target", { requires: { services: { [valueKey]: "^1.0.0" } } })],
    config: profile("probe", "target"),
    error: /missing service "test.value"/,
  },
  {
    name: "conflicting providers",
    extra: [plugin("one", { provides: { [valueKey]: "1.0.0" } }), plugin("two", { provides: { [valueKey]: "1.0.0" } })],
    config: profile("probe", "one", "two"),
    error: /Conflicting providers.*"one" and "two"/,
  },
  {
    name: "incompatible plugin version",
    extra: [plugin("target", { requires: { plugins: { probe: "^2.0.0" } } })],
    config: profile("probe", "target"),
    error: /requires plugin "probe" \^2\.0\.0, found 1\.0\.0/,
  },
  {
    name: "incompatible service version",
    extra: [
      plugin("target", { requires: { services: { [valueKey]: "^2.0.0" } } }),
      plugin("provider", { provides: { [valueKey]: "1.0.0" } }),
    ],
    config: profile("probe", "target", "provider"),
    error: /requires service "test.value" \^2\.0\.0/,
  },
  {
    name: "invalid manifest range",
    extra: [plugin("target", { requires: { plugins: { probe: "latest" } } })],
    config: profile("probe", "target"),
    error: /Invalid ID or version/,
  },
  {
    name: "mixed plugin and service dependency cycle",
    extra: [
      plugin("one", { requires: { services: { [valueKey]: "^1.0.0" } } }),
      plugin("two", { provides: { [valueKey]: "1.0.0" }, requires: { plugins: { one: "^1.0.0" } } }),
    ],
    config: profile("probe", "one", "two"),
    error: /one -> two -> one/,
  },
  {
    name: "duplicate config IDs",
    extra: [],
    config: profile({ id: "probe", enabled: false }, "probe"),
    error: /Duplicate configured plugin/,
  },
  {
    name: "invalid config shape",
    extra: [],
    config: profile({ id: "probe", enable: false }),
    error: /Unknown field config.plugins\[0\]\.enable/,
  },
  {
    name: "invalid schema version",
    extra: [],
    config: { schemaVersion: 2, plugins: [{ id: "probe" }] },
    error: /config.schemaVersion must be 1/,
  },
];

for (const { name, extra, config, error } of invalidPlans) {
  test(`preflight rejects ${name} before setup`, async () => {
    let starts = 0;
    const probe = plugin("probe", { setup() { starts++; } });
    const kernel = new Kernel([probe, ...extra]);
    await assert.rejects(kernel.start(config), error);
    assert.equal(starts, 0);
    await kernel.start(profile("probe"));
    await kernel.stop();
    assert.equal(starts, 1);
  });
}

test("preflight parses plugin settings before setup and ignores disabled plugin entries", async () => {
  const calls = [];
  const first = plugin("first", { setup() { calls.push("first"); } });
  const second = plugin("second", {
    schema: {
      parse(input) {
        if (typeof input !== "string") throw new TypeError("Expected a string");
        return input.trim();
      },
    },
    setup(_, config) { calls.push(config); },
  });
  const kernel = new Kernel([first, second]);
  await assert.rejects(
    kernel.start(profile("first", { id: "second", optional: true, config: 4 })),
    (error) => error.message.includes('Invalid configuration for plugin "second"')
      && error.cause.message === "Expected a string",
  );
  assert.deepEqual(calls, []);
  const report = await kernel.start(profile("first", { id: "second", config: " parsed " }, {
    id: "unknown", enabled: false, config: 17,
  }));
  assert.deepEqual(report.activePlugins, ["first", "second"]);
  assert.deepEqual(calls, ["first", "parsed"]);
  await kernel.stop();
});

test("catalog IDs are unique and application-required plugins must be enabled", async () => {
  const required = plugin("core");
  assert.throws(() => new Kernel([required, required]), /Duplicate catalog plugin/);
  const kernel = new Kernel([required], { requiredPlugins: ["core"] });
  await assert.rejects(kernel.start(profile()), /Required plugin "core"/);
  await assert.rejects(kernel.start(profile({ id: "core", enabled: false })), /Required plugin "core"/);
  await assert.rejects(kernel.start(profile({ id: "core", optional: true })), /Required plugin "core"/);
});

test("service access and registration follow the manifest", async () => {
  const provider = plugin("provider", {
    provides: { [valueKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(valueKey, 1);
      assert.throws(() => ctx.provide(valueKey, 2), /already registered/);
    },
  });
  const consumer = plugin("consumer", {
    requires: { plugins: { provider: "*" } },
    setup(ctx) {
      assert.throws(() => ctx.get(valueKey), /did not declare a dependency/);
      assert.throws(() => ctx.provide(valueKey, 2), /did not declare service/);
    },
  });
  const incomplete = plugin("incomplete", { provides: { "test.other": "1.0.0" } });
  const kernel = new Kernel([provider, consumer, incomplete]);
  await assert.rejects(
    kernel.start(profile("consumer", "provider", "incomplete")),
    (error) => /did not register declared service/.test(error.cause?.message),
  );
  await kernel.start(profile("consumer", "provider"));
  await kernel.stop();
});

test("required failure unwinds failing scope and previous plugins, preserving cleanup errors", async () => {
  const calls = [];
  const probe = plugin("probe", {
    setup(ctx) {
      ctx.onDispose(() => { calls.push("probe"); });
    },
  });
  let context;
  const failure = new Error("boom");
  const cleanupFailure = new Error("cleanup boom");
  const failing = plugin("failing", {
    provides: { [valueKey]: "1.0.0" },
    setup(ctx) {
      context = ctx;
      ctx.provide(valueKey, 3);
      ctx.on(event, () => { calls.push("leaked"); });
      ctx.onDispose(() => { calls.push("first"); });
      ctx.onDispose(async () => {
        calls.push("last");
        throw cleanupFailure;
      });
      throw failure;
    },
  });
  const emitter = plugin("emitter", { setup: (ctx) => ctx.emit(event, 1) });
  const kernel = new Kernel([probe, failing, emitter]);
  await assert.rejects(kernel.start(profile("probe", "failing")), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors.map((item) => item.cause), [failure, cleanupFailure]);
    return true;
  });
  assert.deepEqual(calls, ["last", "first", "probe"]);
  await assert.rejects(context.emit(event, 1), /disposed/);
  assert.throws(() => context.on(event, () => {}), /disposed/);

  await kernel.start(profile("emitter"));
  assert.throws(() => kernel.get(valueKey), /unavailable/);
  assert.deepEqual(calls, ["last", "first", "probe"]);
  await kernel.stop();
});

test("optional setup failure releases partial resources and skips optional dependents", async () => {
  let ticks = 0;
  let events = 0;
  const optional = plugin("optional", {
    provides: { [valueKey]: "1.0.0" },
    setup(ctx) {
      const timer = setInterval(() => { ticks++; }, 1);
      ctx.onDispose(() => clearInterval(timer));
      ctx.on(event, () => { events++; });
      ctx.provide(valueKey, 4);
      throw new Error("unavailable");
    },
  });
  const child = plugin("child", {
    requires: { services: { [valueKey]: "^1.0.0" } },
    setup() { assert.fail("Skipped plugin should not run"); },
  });
  const emitter = plugin("emitter", { setup: (ctx) => ctx.emit(event, 1) });
  const kernel = new Kernel([child, optional, emitter]);
  const optionalEntry = { id: "optional", optional: true };
  const report = await kernel.start(profile({ id: "child", optional: true }, optionalEntry, "emitter"));
  assert.deepEqual(report.activePlugins, ["emitter"]);
  assert.deepEqual(report.skippedPlugins.map(({ id }) => id), ["optional", "child"]);
  assert.match(report.skippedPlugins[0].error.cause.message, /unavailable/);
  assert.match(report.skippedPlugins[1].error.message, /depends on skipped plugin/);
  assert.throws(() => kernel.get(valueKey), /unavailable/);
  await delay(15);
  assert.equal(ticks, 0);
  assert.equal(events, 0);
  await kernel.stop();
  await assert.rejects(kernel.start(profile("child", optionalEntry)), /depends on skipped plugin/);
});

test("failed optional cleanup makes startup fail and rolls back active plugins", async () => {
  let cleaned = false;
  const first = plugin("first", { setup(ctx) { ctx.onDispose(() => { cleaned = true; }); } });
  const failing = plugin("failing", {
    setup(ctx) {
      ctx.onDispose(() => { throw new Error("cleanup failed"); });
      throw new Error("setup failed");
    },
  });
  const kernel = new Kernel([first, failing]);
  await assert.rejects(kernel.start(profile("first", { id: "failing", optional: true })), /Rollback failed/);
  assert.ok(cleaned);
});

test("shutdown clears subscriptions and timers, even when a disposer fails", async () => {
  let ticks = 0;
  let deliveries = 0;
  const emitter = plugin("emitter", { setup: (ctx) => ctx.emit(event, 1) });
  const listener = plugin("listener", {
    async setup(ctx) {
      ctx.on(event, () => { deliveries++; });
      await new Promise((resolve) => {
        const timer = setInterval(() => { ticks++; resolve(); }, 1);
        ctx.onDispose(() => clearInterval(timer));
      });
      ctx.onDispose(() => { throw new Error("dispose failed"); });
    },
  });
  const kernel = new Kernel([listener, emitter]);
  await kernel.start(profile("listener", "emitter"));
  assert.equal(deliveries, 1);
  assert.ok(ticks >= 1);
  await assert.rejects(kernel.stop(), /Kernel shutdown failed/);
  const stoppedTicks = ticks;
  await kernel.start(profile("emitter"));
  await delay(15);
  assert.equal(deliveries, 1);
  assert.equal(ticks, stoppedTicks);
  await kernel.stop();
});

test("event versions route independently, manual unsubscribe is idempotent, and handler errors aggregate", async () => {
  const calls = [];
  const version2 = defineEvent("test.changed", 2);
  const listener = plugin("listener", {
    async setup(ctx) {
      const handler = (payload) => { calls.push(payload); };
      const unsubscribe = ctx.on(event, handler);
      ctx.on(event, handler);
      ctx.on(version2, handler);
      unsubscribe();
      unsubscribe();
      const failure = new Error("listener failed");
      ctx.on(event, async () => { throw failure; });
      ctx.on(event, (payload) => { calls.push(payload + 1); });
      await assert.rejects(ctx.emit(defineEvent("test.changed", 1), 10), (error) => {
        assert.deepEqual(error.errors, [failure]);
        return true;
      });
      await ctx.emit(version2, "version 2");
    },
  });
  const kernel = new Kernel([listener]);
  await kernel.start(profile("listener"));
  assert.deepEqual(calls, [10, 11, "version 2"]);
  await kernel.stop();
});

test("concurrent lifecycle calls fail without changing an in-progress transition", async () => {
  const setup = Promise.withResolvers();
  const stop = Promise.withResolvers();
  const pending = plugin("pending", {
    async setup(ctx) {
      ctx.onDispose(() => stop.promise);
      await setup.promise;
    },
  });
  const kernel = new Kernel([pending]);
  const starting = kernel.start(profile("pending"));
  await assert.rejects(kernel.start(profile()), /starting/);
  await assert.rejects(kernel.stop(), /starting/);
  setup.resolve();
  await starting;
  const stopping = kernel.stop();
  await assert.rejects(kernel.start(profile()), /stopping/);
  await assert.rejects(kernel.stop(), /stopping/);
  stop.resolve();
  await stopping;
  await kernel.start(profile());
  await kernel.stop();
});
