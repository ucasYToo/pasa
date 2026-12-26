import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { traceStoreKey } from "@pasa/types";
import { ExecutionTrace } from "../packages/core/dist/trace.js";
import { profile } from "./fixtures.mjs";

test("legacy tool spans stay unnamed, new parallel tools keep only identifiers across live events and restart", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-tools-"));
  const path = join(dir, "trace.sqlite");
  const config = profile({ id: "store-sqlite", config: { path } });
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });

  await kernel.start(config);
  const old = kernel.get(traceStoreKey).append({
    traceId: "legacy", spanId: "old", parentSpanId: null, causationId: null,
    sessionId: null, jobId: null, actor: "worker", plugin: "core", runtime: "test",
    operation: "tool", phase: "completed", durationMs: 1,
  });
  await kernel.stop();
  const db = new DatabaseSync(path);
  db.exec("ALTER TABLE traces DROP COLUMN toolName");
  db.close();

  await kernel.start(config);
  const live = [];
  const store = kernel.get(traceStoreKey);
  const trace = new ExecutionTrace(store, "test", () => "pa", e => live.push(e));
  const message = trace.message();
  const turn = trace.child(message, "runtime.turn", "worker", "core", "worker");
  const emit = (id, phase, toolName) => trace.detail(turn, {
    type: "tool", id: "PRIVATE_ID" + id, phase, toolName, arguments: "PRIVATE_ARGS", result: "PRIVATE_OUTPUT",
  });
  emit(1, "started", "Read");
  emit(2, "started", "grep");
  emit(2, "failed");
  emit(1, "completed");
  emit(3, "completed", "cat /PRIVATE_FILE");
  emit(4, "started", "webSearch");
  trace.end(turn, "interrupted");
  trace.end(message);
  const tools = live.filter(e => e.operation === "tool");
  assert.deepEqual(tools.map(e => [e.toolName, e.phase]), [
    ["Read", "started"], ["grep", "started"], ["grep", "failed"], ["Read", "completed"],
    [undefined, "completed"], ["webSearch", "started"], ["webSearch", "interrupted"],
  ]);
  assert.equal(tools[2].spanId, tools[1].spanId);
  assert.equal(tools[3].spanId, tools[0].spanId);
  assert.doesNotMatch(JSON.stringify(live), /PRIVATE/);
  await kernel.stop();
  assert.equal((await readFile(path)).includes("PRIVATE"), false);
  await kernel.start(config);
  assert.deepEqual(kernel.get(traceStoreKey).list(), [old, ...live]);
});
