import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { debugStoreKey, jobStoreKey, traceStoreKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

const week = 7 * 24 * 60 * 60 * 1000;
const turn = {
  id: "turn-a", traceId: "trace-a", spanId: "pa-a", actor: "pa", sessionId: "session-a",
  runtime: "fixture", resume: true, tools: "none", instructions: "主助手指令", input: "来自本机的 Web 消息",
};

async function setup(t, memory = false) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.UTC(2027, 0, 3, 23) });
  const kernel = new Kernel([sqliteStorePlugin]);
  const dir = await mkdtemp(join(tmpdir(), "pasa-debug-history-"));
  const path = memory ? ":memory:" : join(dir, "debug.sqlite");
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const open = async () => {
    await kernel.start(profile({ id: "store-sqlite", config: { path } }));
    return kernel.get(debugStoreKey);
  };
  return { open, kernel, path };
}

function rowCount(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare("SELECT count(*) AS n FROM debug_turns").get().n; }
  finally { db.close(); }
}

test("debug flag and bodies survive restarts independently of traces, unfinished turns become interrupted", async t => {
  const { open, kernel } = await setup(t);
  const first = await open();
  assert.equal(first.persistent, true);
  assert.equal(first.enabled, false);
  assert.equal(first.inspect(turn), undefined);
  assert.throws(() => first.setEnabled("false"), TypeError);
  first.setEnabled(true);
  const at = Date.now();
  const finish = first.inspect(turn);
  assert.deepEqual(first.read(turn.traceId, turn.spanId), { ...turn, at, status: "running", output: "" });
  const shadow = { ...turn, actor: "shadow", spanId: "observer", id: "turn-b" };
  first.inspect(shadow);
  const output = "好呀\n<<<PASA_ACTIONS_V2>>>\n{}\n<<<END_PASA_ACTIONS>>>";
  t.mock.timers.tick(34);
  finish("completed", output);
  await kernel.stop();

  const second = await open();
  assert.equal(second.enabled, true);
  assert.deepEqual(second.read(turn.traceId, turn.spanId), { ...turn, at, status: "completed", output, durationMs: 34 });
  assert.deepEqual(second.read(shadow.traceId, shadow.spanId), { ...shadow, at, status: "interrupted", output: "" });
  const worker = { ...turn, id: "turn-c", jobId: "j9", actor: "worker", traceId: "other" };
  const end = second.inspect(worker);
  second.setEnabled(false);
  assert.equal(second.inspect({ ...turn, spanId: "after" }), undefined);
  end("failed", "");
  assert.equal(second.read(worker.traceId, worker.spanId).status, "failed");
  assert.equal(second.read(worker.traceId, shadow.spanId), undefined);
  assert.deepEqual(kernel.get(traceStoreKey).list(), []);
  assert.deepEqual(kernel.get(jobStoreKey).list(), []);
  await kernel.stop();
  const third = await open();
  assert.equal(third.enabled, false);
  assert.equal(third.read(turn.traceId, turn.spanId).output, output);
});

test("debug history expires by start time after 168 hours, even when disabled, idle or offline", async t => {
  const { open, kernel, path } = await setup(t);
  const store = await open();
  store.setEnabled(true);
  const late = store.inspect({ ...turn, input: "EXPIRED_PROMPT_".repeat(500) });
  store.inspect({ ...turn, id: "old", spanId: "old" })("completed", "EXPIRED_RESULT_".repeat(500));
  t.mock.timers.tick(120_000);
  store.inspect({ ...turn, id: "next", spanId: "next" })("completed", "later");
  store.setEnabled(false);
  t.mock.timers.tick(week - 120_001);
  assert.equal(store.read(turn.traceId, turn.spanId).status, "running");
  t.mock.timers.tick(1);
  assert.equal(store.read(turn.traceId, turn.spanId), undefined);
  late("completed", "expired");
  assert.equal(store.read(turn.traceId, "next").output, "later");
  await kernel.stop();
  assert.equal(rowCount(path), 1);
  assert.doesNotMatch((await readFile(path)).toString("utf8"), /EXPIRED_(PROMPT|RESULT)/);
  t.mock.timers.tick(120_000);
  assert.equal(rowCount(path), 1);
  const fresh = await open();
  assert.equal(fresh.read(turn.traceId, "next"), undefined);
  await kernel.stop();
  assert.equal(rowCount(path), 0);
});

test("debug storage masks credentials before writing while preserving ordinary JSON and Unicode", async t => {
  const { open, kernel, path } = await setup(t);
  const store = await open();
  store.setEnabled(true);
  const end = store.inspect({
    ...turn, instructions: "api_key=PRIVATE_KEY_A", input: '{"password":"PRIVATE_KEY_B","text":"春日读书会"}',
  });
  end("completed", "Authorization: Bearer PRIVATE_KEY_C");
  const row = store.read(turn.traceId, turn.spanId);
  assert.equal(row.redacted, true);
  assert.equal(JSON.parse(row.input).text, "春日读书会");
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE_KEY/);
  await kernel.stop();
  assert.ok(!(await readFile(path)).includes("PRIVATE_KEY"));
});

test("no old inspector size or turn count limits, in-memory stores explicitly report non-persistence", async t => {
  const { open, kernel } = await setup(t, true);
  const store = await open();
  assert.equal(store.persistent, false);
  store.setEnabled(true);
  const input = "春天".repeat(800_000) + "\0最后一行";
  const output = "day".repeat(1_400_000) + "<<<END_PASA_ACTIONS>>>";
  store.inspect({ ...turn, input })("completed", output);
  for (let n = 0; n < 55; n++) store.inspect({ ...turn, id: "id-" + n, spanId: "span-" + n })("completed", "ok");
  const row = store.read(turn.traceId, turn.spanId);
  assert.ok(row.input === input && row.output === output);
  assert.equal(row.redacted, undefined);
  await kernel.stop();
  assert.equal((await open()).enabled, false);
});
