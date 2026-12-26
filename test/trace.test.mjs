import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin, sessionEvent } from "@pasa/core";
import { localExecutorPlugin } from "@pasa/executor-local";
import { Kernel } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobStoreKey, memoryStoreKey, traceEvent, traceStoreKey } from "@pasa/types";
import { paJobs, plugin, profile, scriptedPA } from "./fixtures.mjs";

test("live and replayed execution spans connect PA and worker across runtime replacement", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-trace-"));
  const live = [];
  const turns = [];
  const observer = plugin("observer", {
    setup(ctx) {
      ctx.on(traceEvent, (event) => { live.push(event); });
      ctx.on(sessionEvent, ({ trace }) => { turns.push(trace); });
    },
  });
  const kernel = new Kernel([
    assistantPlugin, corePlugin, localExecutorPlugin, sqliteStorePlugin,
    ...[echoRuntimePlugin, streamRuntimePlugin].map(base => scriptedPA(base, text =>
      text === "secret-prompt" ? paJobs([{ goal: "secret-goal", key: "secret-key" }]) : undefined)), observer,
  ]);
  t.after(async () => {
    await kernel.stop();
    await rm(cwd, { recursive: true });
  });
  let cursor = 0;
  for (const runtime of ["fake-echo", "fake-stream"]) {
    const name = `runtime-${runtime}`;
    await kernel.start(profile("observer", "assistant", "executor-local", "core", name, {
      id: "store-sqlite", config: { path: join(cwd, "data.sqlite") },
    }));
    const pa = kernel.get(assistantKey);
    const store = kernel.get(traceStoreKey);
    pa.start({ send() {}, onError: assert.fail });
    kernel.get(memoryStoreKey).set("secret-name", "secret-memory");
    const [receipt] = (await pa.chat("secret-prompt")).jobs;
    await pa.idle();
    const job = kernel.get(jobStoreKey).get(receipt.id);
    assert.equal(job.output, runtime === "fake-echo" ? "echo: secret-goal" : "stream: SECRET-GOAL");
    const jobTrace = store.list({ traceId: job.traceId });
    assert.deepEqual(jobTrace.filter(e => e.jobId === job.id), store.list({ jobId: job.id }));
    assert.ok(jobTrace.every((e) => e.runtime === runtime && e.schemaVersion === 1));
    const dispatch = jobTrace.find((e) => e.operation === "job.dispatch");
    const worker = jobTrace.find((e) => e.operation === "job.execute");
    const turn = jobTrace.find((e) => e.operation === "runtime.turn" && e.actor === "worker");
    const final = jobTrace.find(e => e.operation === "runtime.turn" && e.actor === "pa" && e.phase === "completed");
    assert.equal(dispatch.causationId, final.id);
    assert.equal(dispatch.actor, "pa");
    assert.equal(worker.actor, "worker");
    assert.equal(worker.parentSpanId, dispatch.spanId);
    assert.equal(turn.parentSpanId, worker.spanId);
    assert.notEqual(turn.sessionId, dispatch.sessionId);
    assert.ok(turns.some((e) => e.spanId === turn.spanId && e.traceId === job.traceId));
    assert.ok(store.list({ sessionId: dispatch.sessionId }).some((e) => e.operation === "context"));
    const incremental = store.list({ after: cursor });
    assert.deepEqual(incremental, store.list({ runtime }));
    assert.deepEqual(store.list(), live);
    assert.doesNotMatch(JSON.stringify(live), /secret-/i);
    assert.deepEqual(store.list({ openOnly: true }), []);
    for (const event of incremental) {
      if (event.causationId) {
        assert.ok(incremental.some((prior) => prior.id === event.causationId
          && prior.traceId === event.traceId && prior.sequence < event.sequence));
      }
      if (event.phase === "completed") assert.ok(event.durationMs >= 0);
    }
    cursor = incremental.at(-1).sequence;
    await kernel.stop();
  }
});
