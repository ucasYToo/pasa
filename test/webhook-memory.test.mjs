import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin, ShadowInbox } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobExecutorKey, jobStoreKey, memoryStoreKey, runtimeProviderKey } from "@pasa/types";
import { workerNotes } from "../packages/core/dist/memory.js";
import { workerHandoffs } from "../packages/core/dist/worker-daily.js";
import { localMemory } from "../packages/store-sqlite/dist/memory-files.js";
import { paJobs, plugin, profile } from "./fixtures.mjs";

test("Shadow sees a Webhook task start but cannot persist a note from observation or start", async t => {
  const events = [];
  const fixture = plugin("scripted", {
    provides: { [jobExecutorKey]: "1.0.0", [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(jobExecutorKey, {
        id: "review", workers: [{ id: "ci", name: "CI", instructions: "", runtime: "scripted" }],
        webhookWorkers: () => ["ci"], execute: async () => "External failure report",
      });
      ctx.provide(runtimeProviderKey, {
        id: "scripted", detect: async () => ({ resume: false, interrupt: false }),
        async open() {
          return {
            id: "turn-" + events.length, async close() {},
            async *send({ text, trace }) {
              const input = JSON.parse(text);
              events.push({ input, role: trace.actor });
              if (input.webhook) yield paJobs([{ id: 1, workerId: "ci", goal: "Review CI failure", permission: "readOnly" }]);
              else if (input.request) yield { type: "completed", structuredReply: { note: "", daily: "external observation" } };
              else if (input.snapshot) yield { type: "completed", finalAnswer: "[quiet]\n[note] " +
                (input.snapshot.source ? "external start" : "ordinary patrol") };
              else yield { type: "completed", structuredReply: { outcome: "done", text: "Checked" } };
            },
          };
        },
      });
    },
  });
  const kernel = new Kernel([fixture, assistantPlugin, corePlugin, sqliteStorePlugin]);
  await kernel.start(profile("scripted", "assistant", "core", { id: "store-sqlite", config: { path: ":memory:" } }));
  t.after(() => kernel.stop());
  const pa = kernel.get(assistantKey), inbox = new ShadowInbox();
  pa.start({ inbox, announce: assert.fail, send: assert.fail, onError: assert.fail });
  const result = await pa.webhook({ id: "receipt", traceId: "incoming", hookId: "hook", name: "CI",
    provider: "github", prompt: "Review failed run", workerId: "ci" }, () => {}, t.signal);
  assert.equal(result.text, "Checked");
  assert.equal(kernel.get(jobStoreKey).get("j1").output, "External failure report");
  assert.ok(events.some(e => e.role === "shadow" && e.input.snapshot?.source.kind === "webhook"));
  const start = inbox.snapshot().shadowTurns.find(row => row.kind === "start");
  assert.equal(start.status, "completed");
  assert.equal(start.note, undefined);
  const files = kernel.get(memoryStoreKey).files;
  assert.equal(files.get("shadow", "daily/TODAY.md"), undefined);
  await pa.heartbeat("Patrol", "Check active work", {}, "patrol");
  assert.equal(files.get("shadow", "daily/TODAY.md").content, "- ordinary patrol");
});

test("Worker recall and daily review skip Webhook outputs while retaining ordinary and Mesh results", async t => {
  const at = new Date(2029, 6, 1, 12), end = at.getTime(), start = end - 100;
  const rows = [undefined, { kind: "webhook" }, { kind: "consult" }].map((source, i) => ({
    id: "j" + (i + 1), workerId: "ci", status: "succeeded", updatedAt: start + i, goal: "check",
    externalSource: source, output: ["local", "external event", "mesh"][i],
  }));
  const jobs = { list: () => rows };
  const recall = workerNotes(jobs, "ci", "回顾笔记 j1 j2 j3", at, start);
  assert.match(recall, /local/);
  assert.match(recall, /mesh/);
  assert.doesNotMatch(recall, /external event/);
  const memory = localMemory(":memory:"), sources = [];
  const result = await workerHandoffs({
    jobs, memory, start, end, at, stop: t.signal, timeoutMs: 3000, prompt: "", persona: () => "",
    executor: { workers: [{ id: "ci" }] },
    trace: { child: () => ({}), end() {} },
    sessions: { async runTurn(text) {
      sources.push(...JSON.parse(text.split("\n").at(-1)).sources.map(item => item.jobId));
      return [{ type: "completed", finalAnswer: '{"facts":"checked","todos":"","core":""}' }];
    } },
  });
  assert.deepEqual(result, { reviewed: 1, failed: 0 });
  assert.deepEqual(sources, ["j1", "j3"]);
  assert.doesNotMatch(JSON.stringify(memory.files.list("worker:ci")), /j2\.md|external event/);
});
