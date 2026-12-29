import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { corePlugin } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { workersPlugin } from "@pasa/executor-workers";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { jobExecutorKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";
import { meshInstructions, readOnlyWorker } from "../packages/executor-workers/dist/mesh.js";
import { router } from "../packages/pack/dist/outbox.js";

const job = {
  id: "j1", traceId: "trace", workerId: "ci", key: "webhook:event-1", permission: "readOnly",
  externalSource: { kind: "webhook", requestId: "event-1", nodeId: "hook-1", name: "CI" },
  goal: "Count items: tea, coffee", checkMeshRead() {},
};

test("Webhook dispatch stays local with Mesh enabled, uses a fresh restricted Worker and rechecks the hook", async t => {
  const base = { id: "ci", name: "CI", instructions: "Review failed builds", runtime: "inherit", cwd: "", timeoutMs: 5000 };
  const kernel = new Kernel([echoRuntimePlugin, corePlugin, workersPlugin]);
  await kernel.start(profile("runtime-fake-echo", "core", { id: "executor-workers", config: {
    defaultWorker: base.id,
    workers: [base, { ...base, id: "web", runtime: "codex", webSearch: true },
      { ...base, id: "builder", runtime: "codex", workspaceWrite: true },
      { ...base, id: "stream", runtime: "fake-stream" }],
  } }));
  t.after(() => kernel.stop());
  const local = kernel.get(jobExecutorKey);
  const executor = router(local, { execute() { assert.fail("not a Mesh admission"); } },
    () => assert.fail("no Mesh destination lookup"));
  assert.deepEqual(executor.webhookWorkers(), ["ci", "builder"]);
  const opened = [];
  const run = patch => executor.execute({ ...job, ...patch }, t.signal, (id, scope) => {
    opened.push({ id, scope });
    return { actor: "worker", spanId: id };
  });
  for (const patch of [
    { permission: "full", workerId: "builder" }, { permission: undefined }, { workerId: "web" },
    { workerId: "pack." + "a".repeat(32) }, { workerId: "stream" }, { runtimeOverride: "codex" },
    { cwd: tmpdir() }, { sessionId: "other" }, { continueFrom: "j2" }, { retryOf: "j0" },
    { key: "webhook:other" }, { externalSource: undefined }, { checkMeshRead: undefined },
    { externalSource: { ...job.externalSource, kind: "dispatch" } }, { goal: "password: dummy-value" },
  ]) await assert.rejects(run(patch));
  await assert.rejects(run({ checkMeshRead() { throw new Error("disabled"); } }), /disabled/);
  assert.equal(opened.length, 0);
  let checks = 0;
  assert.equal(await run({ checkMeshRead() { ++checks; } }), "2");
  assert.ok(checks >= 3);
  assert.equal(opened.length, 2);
  assert.notEqual(opened[0].id, opened[1].id);
  assert.ok(opened.every(row => row.scope === undefined));
});

test("Failed CI event can be reviewed against only the selected Worker's shared notes and documents", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-hook-ci-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const mesh = join(cwd, "mesh");
  await mkdir(mesh);
  await writeFile(join(cwd, "private.md"), "local only");
  await symlink(join(cwd, "private.md"), join(mesh, "shortcut.md"));
  await writeFile(join(mesh, "guide.md"), "When build fails, check the compile step first.");
  await writeFile(join(mesh, "logs.md"), "password: dummy-value");
  await writeFile(join(mesh, "internal.md"), "[private] not shared");
  const ci = { ...job, goal: "workflow_run: build completed with failure",
    externalContext: "Build logs require owner access." };
  assert.match(meshInstructions(ci, true), /Webhook/);
  const requests = [{ meshTool: "list" }, { meshTool: "read", path: "mesh/guide.md" },
    { meshTool: "read", path: "mesh/../private.md" }, { meshTool: "read", path: "memory/notes/mesh.md" }];
  const events = [];
  const answer = await readOnlyWorker(ci, cwd, false, t.signal, async prompt => {
    if (requests.length) return JSON.stringify(requests.shift());
    const { goal, meshResults } = JSON.parse(prompt);
    assert.equal(goal, ci.goal);
    assert.deepEqual(meshResults[0].matches, [{ path: "memory/notes/mesh.md" }, { path: "mesh/guide.md" }]);
    assert.equal(meshResults[1].text, "When build fails, check the compile step first.");
    assert.equal(meshResults[2].error, "unavailable");
    assert.equal(meshResults[3].text, ci.externalContext);
    return "Build failed. Check compile logs with the owner. Cause not verified.";
  }, async event => events.push(event));
  assert.match(answer, /Cause not verified/);
  assert.deepEqual(events.filter(e => e.phase !== "started").map(e => [e.toolName, e.phase]), [
    ["webhook.list", "completed"], ["webhook.read", "completed"], ["webhook.read", "failed"], ["webhook.read", "completed"],
  ]);
  assert.doesNotMatch(JSON.stringify(events), /compile|logs|private/);
});
