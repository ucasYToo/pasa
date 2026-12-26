import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { deepseekPlugin } from "@pasa/runtime-deepseek";
import { runtimeProviderKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

const options = { tools: "none", keepAlive: true, instructions: "first" };
const sdk = `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const patch = JSON.parse(readFileSync(process.argv.at(-1)));
const persona = patch.find(p => p.id === "system-prompt")?.config.personaPrefix;
let turn = 0, resumed = false, sid, sequence = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  assert.equal(id, ++sequence);
  const reply = () => console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
  if (method === "session/resume") {
    assert.equal(params.permissionMode, "read-only");
    sid = params.sessionId;
    resumed = true;
  }
  if (method !== "session/prompt") { reply(); continue; }
  sid ??= params.sessionId;
  assert.equal(sid, params.sessionId);
  const event = (type, data = {}) => console.log(JSON.stringify({
    jsonrpc: "2.0", method: "session.event", params: { sessionId: sid, event: { type, data: { turn, ...data } } },
  }));
  turn++;
  event("turn/start");
  reply();
  const text = params.contentBlocks[0].text;
  if (text === "hold") { event("tool/call", { callId: "tool" }); await new Promise(() => {}); }
  if (text === "crash") process.exit(2);
  const answer = JSON.stringify({ pid: process.pid, turn, resumed, persona });
  event("assistant/message", { message: { role: "assistant", source: { kind: "model" }, content: [
    { type: "text", text: answer },
  ] } });
  event("turn/end", { reason: { kind: "completed" } });
}
`;

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-resident-"));
  const command = join(cwd, "fixture.mjs");
  const kernel = new Kernel([deepseekPlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(cwd, { recursive: true, force: true });
  });
  await writeFile(command, sdk, { mode: 0o700 });
  await kernel.start(profile({ id: "runtime-deepseek", config: { cwd, command } }));
  return { kernel, runtime: kernel.get(runtimeProviderKey) };
}

async function send(session, text = "test") {
  try {
    const events = await Array.fromAsync(session.send({ id: "turn", text }));
    return JSON.parse(events.at(-1).finalAnswer);
  } finally {
    await session.close();
  }
}

const gone = pid => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });

test("DeepSeek keeps the main SDK through logical closes and resumes a changed persona in a fresh process", async t => {
  const { runtime, kernel } = await setup(t);
  const first = await runtime.open(options);
  const initial = await send(first);
  assert.deepEqual(runtime.mainProcess(), { pid: initial.pid, sessionId: first.id });
  const second = await send(await runtime.resume(first.id, options));
  assert.deepEqual(second, { ...initial, turn: 2 });
  const refreshed = await send(await runtime.resume(first.id, { ...options, instructions: "new" }));
  assert.deepEqual(refreshed, { pid: refreshed.pid, turn: 1, resumed: true, persona: "new" });
  gone(initial.pid);
  await runtime.releaseMain();
  assert.equal(runtime.mainProcess(), undefined);
  gone(refreshed.pid);
  const fresh = await send(await runtime.open(options));
  assert.equal(fresh.resumed, false);
  await kernel.stop();
  gone(fresh.pid);
});

test("DeepSeek isolates one-shot turns and drops an interrupted or crashed main process", async t => {
  const { runtime } = await setup(t);
  const main = await runtime.open(options);
  const hold = main.send({ id: "turn", text: "hold" })[Symbol.asyncIterator]();
  assert.equal((await hold.next()).value.phase, "started");
  const { pid } = runtime.mainProcess();
  await assert.rejects(send(await runtime.open(options)), /busy/);
  const shadow = await send(await runtime.open({ tools: "none", instructions: "shadow" }));
  assert.equal(shadow.persona, "shadow");
  gone(shadow.pid);
  assert.equal(runtime.mainProcess().pid, pid);
  const interrupted = hold.next();
  await main.close();
  assert.equal((await interrupted).value.type, "interrupted");
  assert.equal((await hold.next()).done, true);
  gone(pid);
  assert.equal(runtime.mainProcess(), undefined);
  await assert.rejects(send(await runtime.resume(main.id, options), "crash"), /exited/);
  assert.equal(runtime.mainProcess(), undefined);
  const recovered = await send(await runtime.resume(main.id, options));
  assert.equal(recovered.resumed, true);
  assert.equal(recovered.turn, 1);
});

test("DeepSeek changes a resident SDK model or effort without losing the conversation", async t => {
  const { runtime } = await setup(t);
  const first = await runtime.open(options);
  let prior = await send(first);
  const changed = { ...options, model: "deepseek-v4-pro", effort: "high" };
  for (const next of [{ ...options, effort: "high" }, changed, { ...changed, effort: "low" }]) {
    const current = await send(await runtime.resume(first.id, next));
    assert.equal(current.resumed, true);
    assert.notEqual(current.pid, prior.pid);
    gone(prior.pid);
    prior = current;
  }
  const same = await send(await runtime.resume(first.id, { ...changed, effort: "low" }));
  assert.equal(same.pid, prior.pid);
  assert.equal(same.turn, 2);
});
