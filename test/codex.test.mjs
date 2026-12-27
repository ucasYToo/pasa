import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { completedText, corePlugin, sessionServiceKey } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { codexRuntimePlugin, codexTextPlugin, codexWebWorkerPlugin } from "@pasa/runtime-codex";
import { testRuntimeProvider } from "@pasa/testkit";
import { RuntimeBusyError, RuntimeUnavailableError, runtimeProviderKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

async function start(t, defaults = {}) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "pasa-codex-"));
  const command = join(cwd, "codex.mjs");
  const kernel = new Kernel([codexRuntimePlugin, corePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(cwd, { recursive: true, force: true });
  });
  await copyFile(new URL("./fixtures/codex.mjs", import.meta.url), command);
  await chmod(command, 0o700);
  await kernel.start(profile({ id: "runtime-codex", config: { command, cwd, ...defaults } }, "core"));
  const runtime = kernel.get(runtimeProviderKey);
  assert.ok(await runtime.detect());
  assert.equal(runtime.resumeScope, `codex:${cwd}`);
  return { kernel, runtime, command };
}

testRuntimeProvider("runtime-codex (mock stdio)", async (t) => (await start(t)).runtime);

test("Codex forwards tool identifiers but never command text, arguments or service addresses", async t => {
  const { runtime } = await start(t);
  const session = await runtime.open();
  const events = await Array.fromAsync(session.send({ id: "1", text: "named-tools" }));
  const tools = events.filter(e => e.type === "tool");
  assert.deepEqual(tools.map(e => e.toolName),
    ["lookup_document", "commandExecution", "get_status", undefined, undefined].flatMap(name => [name, name]));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
});

test("Codex forwards developer instructions and returns only the current turn's final assistant answer", async (t) => {
  const { runtime } = await start(t);
  const session = await runtime.open({ instructions: "initial" });
  const events = (target, text) => Array.fromAsync(target.send({ id: text, text }));
  const streamed = { type: "text", text: "streamed" };
  assert.deepEqual(await events(session, "structured-good"), [
    streamed, { type: "completed", finalAnswer: "answer for initial" },
  ]);
  assert.deepEqual(await events(session, "structured-no-final"), [streamed, { type: "completed" }]);
  await session.close();
  const resumed = await runtime.resume(session.id, { instructions: "resumed" });
  assert.deepEqual(await events(resumed, "structured-good"), [
    streamed, { type: "completed", finalAnswer: "answer for resumed" },
  ]);
  assert.deepEqual(await events(resumed, "structured-interrupted"), [streamed, { type: "interrupted" }]);
  await assert.rejects(events(resumed, "structured-failed"), /turn failed/);
});

async function probe(session, text = "writer-probe") {
  const events = await Array.fromAsync(session.send({ id: "probe", text }));
  return JSON.parse(events.at(-1).finalAnswer);
}

test("Core forwards the explicit Worker write policy on Codex open and resume, without changing other sessions", async t => {
  const { kernel, runtime } = await start(t);
  const service = kernel.get(sessionServiceKey);
  let resumeId;
  const check = async options => JSON.parse(completedText(await service.runTurn("sandbox-probe", undefined, options)));
  assert.equal(await check({}), "read-only");
  assert.equal(await check({ workspaceWrite: true, onOpen(id) { resumeId = id; } }), "workspace-write");
  assert.ok(resumeId);
  assert.equal(await check({ resumeId, workspaceWrite: true }), "workspace-write");
  assert.equal(await check({ resumeId, workspaceWrite: false }), "read-only");
  assert.equal(await check({ instructions: "regular Worker" }), "read-only");
  await assert.rejects(runtime.open({ workspaceWrite: true, instructions: "unexpected-extra-root" }), /did not confirm/);
  assert.equal((await probe(await runtime.open(), "lifecycle")).resumed.length, 2);
});

test("Codex workspace writes are unavailable to residents, ephemeral, tool-free, search and text sessions", async t => {
  const { kernel, runtime } = await start(t);
  for (const state of [{ residentRole: "pa" }, { residentRole: "shadow" }, { keepAlive: true },
    { tools: "none" }, { ephemeral: true }]) {
    const options = { workspaceWrite: true, ...state };
    await assert.rejects(kernel.get(sessionServiceKey).runTurn("test", undefined, options), /regular Worker/);
    await assert.rejects(runtime.open(options), /regular Codex Worker/);
  }
  for (const plugin of [codexTextPlugin(), codexWebWorkerPlugin]) {
    const isolated = new Kernel([plugin]);
    t.after(() => isolated.stop());
    await isolated.start(profile(plugin.manifest.id));
    await assert.rejects(isolated.get(runtimeProviderKey).open({ workspaceWrite: true }), /cannot request workspace writes/);
  }
});

test("Codex residents reject unsafe sandboxes and unexpected tools before returning a reply", async t => {
  const { runtime } = await start(t);
  for (const residentRole of ["pa", "shadow"]) {
    const options = { keepAlive: true, tools: "none", residentRole };
    await assert.rejects(runtime.open({ ...options, instructions: "unsafe-network" }), /read-only session/);
    const session = await runtime.open(options);
    await assert.rejects(probe(session, "disallowed-tool"), /Unexpected tool/);
    await session.close();
  }
});

test("Codex starts, resumes and forks in the requested directory on the same app-server", async t => {
  const { runtime, command } = await start(t);
  const base = dirname(command), cwd = join(base, "worker files");
  assert.equal(runtime.cwd, base);
  await mkdir(cwd);
  const owner = await runtime.open();
  const { pid } = await probe(owner, "cwd-probe");
  const worker = await runtime.open({ cwd });
  assert.deepEqual(await probe(worker, "cwd-probe"), { cwd, base, pid });
  await worker.close();
  const resumed = await runtime.resume(worker.id, { cwd });
  assert.deepEqual(await probe(resumed, "cwd-probe"), { cwd, base, pid });
  const resident = { keepAlive: true, tools: "none", residentRole: "pa" };
  const fork = await runtime.resume("busy-fixture-pa", { ...resident, cwd });
  assert.deepEqual(await probe(fork, "cwd-probe"), { cwd, base, pid });
  await fork.close();
  const moved = await runtime.resume(fork.id, resident);
  assert.deepEqual(await probe(moved, "cwd-probe"), { cwd: base, base, pid });
  assert.deepEqual(await probe(owner, "cwd-probe"), { cwd: base, base, pid });
});

test("Codex lists visible models on every page and keeps each model's advertised efforts", async t => {
  const { command } = await start(t);
  assert.deepEqual(await codexRuntimePlugin.models.list({ command }), {
    defaultModel: "demo-alpha",
    models: [
      { id: "demo-alpha", label: "Demo A", efforts: ["medium", "high"], defaultEffort: "medium" },
      { id: "demo-beta", efforts: ["low", "custom"], defaultEffort: "low" },
    ],
  });
  const custom = await codexRuntimePlugin.models.list({ command, model: "demo-beta", effort: "custom" });
  assert.equal(custom.defaultModel, "demo-beta");
  assert.equal(custom.models[1].defaultEffort, "custom");
});

test("Codex selects a model per turn without reopening the resident or inheriting another model's effort", async t => {
  const defaults = { model: "demo-alpha", effort: "medium" };
  const { runtime } = await start(t, defaults);
  const options = { residentRole: "pa", keepAlive: true, tools: "none" };
  const idle = { resumed: [], forked: [], unsubscribed: [] };
  const first = await runtime.open(options);
  assert.deepEqual(await probe(first, "lifecycle"), { ...idle, ...defaults });
  await first.close();
  const second = await runtime.resume(first.id, { ...options, model: "demo-beta" });
  assert.deepEqual(await probe(second, "lifecycle"), { ...idle, model: "demo-beta" });
  await second.close();
  const third = await runtime.resume(first.id, { ...options, effort: "high" });
  assert.deepEqual(await probe(third, "lifecycle"), { ...idle, model: "demo-alpha", effort: "high" });
});

test("Codex forks an occupied PA or Shadow before sending and resumes the new thread normally", async t => {
  const { runtime } = await start(t);
  let turns = 0;
  for (const residentRole of ["pa", "shadow"]) {
    const instructions = residentRole === "pa" ? "与用户沟通的主助手" : "影子 Shadow";
    const options = { residentRole, keepAlive: true, tools: "none", instructions };
    const original = "busy-fixture-" + residentRole;
    const session = await runtime.resume(original, options);
    assert.equal(session.id, "fork-of-" + original);
    assert.deepEqual(await probe(session), { threadId: session.id, system: instructions, turns: ++turns });
    await session.close();
    const next = await runtime.resume(session.id, options);
    assert.equal(next.id, session.id);
    assert.deepEqual(await probe(next), { threadId: session.id, system: instructions, turns: ++turns });
    await next.close();
  }
  const originals = ["busy-fixture-pa", "busy-fixture-shadow"];
  const observer = await runtime.open();
  assert.deepEqual(await probe(observer, "lifecycle"), { resumed: originals, forked: originals, unsubscribed: [] });
  await runtime.releaseMain();
  const after = await probe(observer, "lifecycle");
  assert.deepEqual(after.unsubscribed.sort(), originals.map(id => "fork-of-" + id));
});

test("Codex never forks Workers or unrelated failures, rejects a reused ID and never replays a submitted turn", async t => {
  const { runtime } = await start(t);
  const options = { residentRole: "pa", keepAlive: true, tools: "none", instructions: "与用户沟通的主助手" };
  await assert.rejects(runtime.resume("busy-fixture-worker", { instructions: "Worker" }), /active writer/);
  await assert.rejects(runtime.resume("denied-fixture", options), /access denied/);
  await assert.rejects(runtime.resume("wrong-id-fixture", options), /another-thread already has an active writer/);
  await assert.rejects(runtime.resume("busy-fixture-invalid", options), /Invalid Codex thread ID/);
  await assert.rejects(runtime.resume("busy-fixture-wrong-parent", options), /Invalid Codex thread ID/);
  await assert.rejects(runtime.resume("busy-fixture-fork-error", options), RuntimeBusyError);
  const live = await runtime.resume("working-fixture", options);
  await assert.rejects(Array.fromAsync(live.send({ id: "once", text: "writer-conflict-after-start" })), /active writer/);
  assert.equal((await probe(live)).turns, 2);
  assert.deepEqual((await probe(live, "lifecycle")).forked, [
    "busy-fixture-invalid", "busy-fixture-wrong-parent", "busy-fixture-fork-error",
  ]);
});

test("Codex isolates idle PA and Shadow threads from Workers and releases only the selected role", async t => {
  const { runtime } = await start(t);
  const pa = { keepAlive: true, tools: "none", residentRole: "pa", instructions: "first" };
  const shadow = { ...pa, residentRole: "shadow", instructions: "second" };
  const [a, b] = await Promise.all([runtime.open(pa), runtime.open(shadow)]);
  await assert.rejects(runtime.open(pa), /already open/);
  await Promise.all([a.close(), b.close()]);
  await assert.rejects(probe(a), /closed/);
  await assert.rejects(runtime.resume(a.id), /already open/);
  await assert.rejects(runtime.resume(b.id, pa), /already open/);
  const changed = await runtime.resume(a.id, { ...pa, instructions: "updated" });
  assert.equal((await probe(changed)).system, "updated");
  await changed.close();
  await runtime.releaseMain("pa");
  await runtime.releaseMain("pa");
  const existing = await runtime.resume(b.id, shadow);
  assert.equal((await probe(existing)).system, "second");
  assert.deepEqual(await probe(existing, "lifecycle"), { resumed: [a.id], forked: [], unsubscribed: [a.id, a.id] });
  const [restored] = await Promise.all([
    runtime.resume(a.id, pa),
    assert.rejects(runtime.resume(a.id, { instructions: "Worker" }), /already open/),
  ]);
  assert.equal((await probe(restored)).system, "first");
  assert.deepEqual((await probe(restored, "lifecycle")).resumed, [a.id, a.id]);
});

test("Codex reset interrupts an active resident before unsubscribing and accepts a fresh thread", { timeout: 5000 }, async t => {
  const { runtime } = await start(t);
  const pa = { keepAlive: true, tools: "none", residentRole: "pa" };
  const resident = await runtime.open(pa);
  const stream = resident.send({ id: "active", text: "hold" })[Symbol.asyncIterator]();
  await stream.next();
  const done = stream.next();
  await runtime.releaseMain("pa");
  assert.deepEqual((await done).value, { type: "interrupted" });
  assert.ok((await stream.next()).done);
  const next = await runtime.open(pa);
  assert.notEqual(next.id, resident.id);
  assert.deepEqual((await probe(next, "lifecycle")).unsubscribed, [resident.id]);
});

test("Codex isolates concurrent threads and filters stale turn events", { timeout: 5000 }, async (t) => {
  const { runtime } = await start(t);
  const background = await runtime.open();
  const foreground = await runtime.open();
  const stream = background.send({ id: "one", text: "hold" })[Symbol.asyncIterator]();
  assert.deepEqual((await stream.next()).value, { type: "text", text: "hold" });
  assert.deepEqual(await Array.fromAsync(foreground.send({ id: "two", text: "foreground" })), [
    { type: "text", text: "foreground" },
    { type: "completed" },
  ]);
  await background.interrupt();
  assert.deepEqual((await stream.next()).value, { type: "interrupted" });
  assert.ok((await stream.next()).done);
});

test("Codex waits for turn/started before sending an early interrupt", { timeout: 5000 }, async (t) => {
  const { runtime } = await start(t);
  const session = await runtime.open();
  const controller = new AbortController();
  const stream = session.send({ id: "one", text: "hold" }, controller.signal)[Symbol.asyncIterator]();
  const pending = stream.next();
  controller.abort();
  assert.deepEqual((await pending).value, { type: "interrupted" });
  assert.ok((await stream.next()).done);
});

test("Closing an active thread releases its stream and permits resume", { timeout: 5000 }, async (t) => {
  const { runtime } = await start(t);
  const session = await runtime.open();
  const stream = session.send({ id: "one", text: "hold" })[Symbol.asyncIterator]();
  await stream.next();
  const done = stream.next();
  await session.close();
  assert.deepEqual((await done).value, { type: "interrupted" });
  assert.ok((await stream.next()).done);
  const resumed = await runtime.resume(session.id);
  assert.equal(resumed.id, session.id);
});

test("Codex abort and close settle even if both turn notifications are lost", { timeout: 5000 }, async (t) => {
  const { runtime } = await start(t);
  const [first, second] = await Promise.all([runtime.open(), runtime.open()]);
  const controller = new AbortController();
  const aborted = Array.fromAsync(first.send({ id: "one", text: "silent" }, controller.signal));
  const closed = Array.fromAsync(second.send({ id: "two", text: "silent" }));
  // The mock processes requests in order. This reply follows both turn/start responses.
  const barrier = await runtime.open();
  await barrier.close();
  controller.abort();
  const [firstEvents, secondEvents] = await Promise.all([aborted, closed, second.close()]);
  assert.deepEqual(firstEvents, [{ type: "interrupted" }]);
  assert.deepEqual(secondEvents, [{ type: "interrupted" }]);
  await first.close();
});

test("Codex ends the stream on interrupt acknowledgement and keeps earlier completions", { timeout: 5000 }, async (t) => {
  const { runtime } = await start(t);
  const session = await runtime.open();
  for (const [text, expected] of [["no-completion", "interrupted"], ["complete-first", "completed"]]) {
    const controller = new AbortController();
    const stream = session.send({ id: text, text }, controller.signal)[Symbol.asyncIterator]();
    assert.equal((await stream.next()).value.type, "text");
    const pending = stream.next();
    controller.abort();
    assert.deepEqual((await pending).value, { type: expected });
    assert.ok((await stream.next()).done);
  }
});

test("Codex abort surfaces the server's interrupt error", { timeout: 5000 }, async (t) => {
  const { runtime } = await start(t);
  const session = await runtime.open();
  const controller = new AbortController();
  const stream = session.send({ id: "one", text: "interrupt-error" }, controller.signal)[Symbol.asyncIterator]();
  assert.equal((await stream.next()).value.type, "text");
  const pending = stream.next();
  controller.abort();
  await assert.rejects(pending, /scripted interrupt failure/);
});

test("Codex distinguishes failed turns from an unavailable app-server", { timeout: 5000 }, async (t) => {
  const { runtime } = await start(t);
  const session = await runtime.open();
  await assert.rejects(Array.fromAsync(session.send({ id: "one", text: "fail" })), (error) => {
    assert.equal(error.constructor, Error);
    assert.match(error.message, /scripted failure/);
    return true;
  });
  await assert.rejects(Array.fromAsync(session.send({ id: "two", text: "exit" })), RuntimeUnavailableError);
  await assert.rejects(runtime.open(), RuntimeUnavailableError);
});

test("Codex shutdown settles an active stream", { timeout: 5000 }, async (t) => {
  const { kernel, runtime } = await start(t);
  const session = await runtime.open();
  const stream = session.send({ id: "one", text: "hold" })[Symbol.asyncIterator]();
  await stream.next();
  const done = stream.next();
  await kernel.stop();
  assert.deepEqual((await done).value, { type: "interrupted" });
  assert.equal(await runtime.detect(), null);
});

test("Codex shutdown tolerates app-server exit while releasing resident threads and Workers", async t => {
  for (const options of [{ keepAlive: true, tools: "none", residentRole: "pa" }, {}]) {
    const { kernel, runtime } = await start(t);
    const session = await runtime.open({ ...options, instructions: "exit-on-unsubscribe" });
    await probe(session);
    if (options.residentRole) await session.close();
    await kernel.stop();
    assert.equal(await runtime.detect(), null);
  }
});

test("Codex still reports disconnects on reset and RPC rejections on shutdown", async t => {
  const options = { keepAlive: true, tools: "none", residentRole: "shadow" };
  const { runtime } = await start(t);
  await (await runtime.open({ ...options, instructions: "exit-on-unsubscribe" })).close();
  await assert.rejects(runtime.releaseMain("shadow"), RuntimeUnavailableError);
  const second = await start(t);
  await (await second.runtime.open({ ...options, instructions: "reject-unsubscribe" })).close();
  await assert.rejects(second.kernel.stop(), error =>
    error instanceof AggregateError && error.errors[0].cause?.message === "scripted unsubscribe failure");
});
