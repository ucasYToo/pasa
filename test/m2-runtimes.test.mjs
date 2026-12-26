import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { testRuntimeProvider } from "@pasa/testkit";
import { runtimeProviderKey } from "@pasa/types";
import { claudePlugin } from "@pasa/runtime-claude";
import { deepseekPlugin } from "@pasa/runtime-deepseek";
import { profile } from "./fixtures.mjs";

const events = (session, text) => Array.fromAsync(session.send({ id: "turn", text }));

for (const plugin of [claudePlugin, deepseekPlugin]) {
  const { id } = plugin.manifest;
  const deepseek = plugin === deepseekPlugin;
  const support = plugin.models;
  async function fixture(t) {
    const cwd = await mkdtemp(join(tmpdir(), "pasa-runtime-"));
    const command = join(cwd, "mock.mjs");
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await copyFile(new URL("./fixtures/m2-runtime.mjs", import.meta.url), command);
    await chmod(command, 0o700);
    return { cwd, command, ...(deepseek && { provider: "deepseek-account" }) };
  }
  async function start(t, overrides = {}) {
    const kernel = new Kernel([plugin]);
    t.after(() => kernel.stop());
    const config = { ...await fixture(t), model: "test-model", effort: "high", ...overrides };
    await kernel.start(profile({ id, config }));
    return kernel.get(runtimeProviderKey);
  }

  testRuntimeProvider(id, start);

  test(id + ": inherited launcher stays rooted while Worker sessions run in their own directory", async t => {
    const runtime = await start(t, { command: "./mock.mjs" });
    const base = await realpath(runtime.cwd), cwd = join(base, "worker files");
    await mkdir(cwd);
    const read = async session => {
      const result = await events(session, "cwd");
      await session.close();
      return result.at(-1).finalAnswer;
    };
    const worker = await runtime.open({ cwd });
    assert.deepEqual(await Promise.all([read(worker), read(await runtime.open())]), [cwd, base]);
    assert.equal(await read(await runtime.resume(worker.id, { cwd })), cwd);
  });

  test(id + ": discovery returns model metadata only and uses local defaults without a CLI", async t => {
    const config = await fixture(t);
    const catalog = await support.list(config);
    assert.equal(catalog.custom, true);
    assert.equal(catalog.defaultModel, deepseek ? "deepseek-flash" : "preview");
    assert.deepEqual(catalog.models, deepseek ? [{ id: "preview", label: "Preview" }] : [
      { id: "preview", label: "Preview", efforts: ["low", "xhigh"] },
      { id: "fast", label: "Fast", efforts: [] },
    ]);
    assert.deepEqual(catalog.efforts, deepseek ? ["off", "high"] : ["low", "medium", "high", "xhigh", "max"]);
    assert.doesNotMatch(JSON.stringify(catalog), /fixture-private-details/);
    const fallback = await support.list({ ...config, command: join(config.cwd, "absent"), model: "custom-route" });
    assert.equal(fallback.defaultModel, "custom-route");
    assert.ok(fallback.models.some(m => m.id === (deepseek ? "deepseek-flash" : "opus")));
    for (const invalid of [{ effort: deepseek ? "medium" : "off" }, { model: "--flag" }, { model: "a\nb" }]) {
      assert.throws(() => support.validate(invalid), TypeError);
      assert.throws(() => plugin.prepare(invalid), TypeError);
    }
  });

  test(id + ": per-session model and effort override defaults on both new and resumed turns", async t => {
    const runtime = await start(t);
    const effort = deepseek ? "off" : "xhigh";
    const session = await runtime.open({ model: "model-a", effort });
    const selection = async session => {
      const result = await events(session, "selection");
      await session.close();
      return JSON.parse(result.at(-1).finalAnswer);
    };
    assert.deepEqual(await selection(session), ["model-a", effort, false]);
    assert.deepEqual(await selection(await runtime.resume(session.id, { model: "model-b", effort: "max" })), ["model-b", "max", true]);
    assert.deepEqual(await selection(await runtime.resume(session.id, { model: "model-c" })), ["model-c", null, true]);
    assert.deepEqual(await selection(await runtime.resume(session.id)), ["test-model", "high", true]);
  });

  test(`${id}: rejects invalid settings and concurrent use of a session`, async t => {
    for (const config of [{ command: "" }, { model: 2 }, { apiKey: "private" }, { provider: "invalid" }]) {
      assert.throws(() => plugin.prepare(config), TypeError);
    }
    const runtime = await start(t);
    const session = await runtime.open();
    await assert.rejects(runtime.resume(session.id), /already open/);
    await assert.rejects(runtime.resume(""), /Invalid session/);
  });

  test(`${id}: only trusted final output reaches PA and instructions refresh on resume`, async t => {
    const runtime = await start(t);
    const options = { instructions: "fresh prompt", tools: "none" };
    const session = await runtime.open(options);
    assert.equal((await events(session, "check")).at(-1).finalAnswer, "ok");
    await session.close();
    const resumed = await runtime.resume(session.id, options);
    assert.equal((await events(resumed, "check")).at(-1).finalAnswer, "continued");
  });

  test(`${id}: reports only tool lifecycle and measured usage`, async t => {
    const session = await (await start(t)).open();
    assert.deepEqual(await events(session, "tool"), [
      { type: "tool", id: "call", phase: "started", toolName: deepseek ? "read" : "Read" },
      { type: "tool", id: "call", phase: "failed" },
      { type: "usage", usage: { inputTokens: 7, outputTokens: 3, cachedInputTokens: 2,
        ...(!deepseek && { costUSD: 0.001 }) } },
      { type: "text", text: "ok" },
      { type: "completed", finalAnswer: "ok" },
    ]);
  });

  test(`${id}: rejects failed, truncated and missing terminal replies`, async t => {
    const runtime = await start(t);
    for (const text of ["fail", "truncated", "missing"]) {
      await assert.rejects(events(await runtime.open(), text), error =>
        /failed|final answer/.test(error.message) && !error.message.includes("fixture-private-details"));
    }
  });

  test(`${id}: closes a live subprocess and prevents new turns`, { timeout: 5000 }, async t => {
    const session = await (await start(t)).open();
    const iterator = session.send({ id: "x", text: "hold" })[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value.phase, "started");
    await assert.rejects(events(session, "x"), /busy/);
    const pending = iterator.next();
    await session.close();
    assert.deepEqual((await pending).value, { type: "interrupted" });
    assert.ok((await iterator.next()).done);
    await assert.rejects(events(session, "x"), /closed/);
  });
}
