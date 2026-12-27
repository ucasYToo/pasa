import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sessionServiceKey } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobExecutorKey, jobStoreKey } from "@pasa/types";
import { Preferences } from "../packages/cli/dist/settings.js";
import { plugin, profile } from "./fixtures.mjs";

const writer = { id: "writer", name: "编辑", instructions: "校对", timeoutMs: 0, runtime: "inherit", cwd: "" };
const web = { ...writer, id: "web", runtime: "codex", webSearch: true };
const signal = new AbortController().signal;

async function fixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "pasa-worker-runtime-"));
  const path = join(dir, "test.sqlite");
  const directories = [];
  const parent = plugin("parent", {
    provides: { [sessionServiceKey]: "1.1.0" },
    setup(ctx) {
      ctx.provide(sessionServiceKey, {
        runtimeId: "script", resumeScope: "local",
        async runTurn(text, _signal, options) {
          directories.push(options.cwd);
          return [{ type: "completed", finalAnswer: "parent: " + text }];
        },
      });
    },
  });
  const kernel = new Kernel([parent, workersPlugin, sqliteStorePlugin]);
  t.after(async () => { await kernel.stop(); await rm(dir, { recursive: true, force: true }); });
  async function start(inheritedCwd = dir, member = writer) {
    await kernel.start(profile("parent", { id: "store-sqlite", config: { path } },
      { id: "executor-workers", config: { workers: [member, web], defaultWorker: member.id, inheritedCwd } }));
    return { jobs: kernel.get(jobStoreKey), executor: kernel.get(jobExecutorKey) };
  }
  return { dir, path, start, directories, stop: () => kernel.stop() };
}

test("the same member can run different adapters concurrently without changing its role or the isolated web route", async t => {
  const app = await fixture(t);
  const { executor } = await app.start(app.dir, { ...writer, runtime: "fake-echo" });
  const before = executor.workers;
  assert.equal(executor.concurrency, 3);
  const execute = runtimeOverride => executor.execute({ workerId: writer.id, goal: "task", runtimeOverride }, signal, () => {});
  assert.deepEqual(await Promise.all([execute(), execute("fake-stream"), execute("fake-echo")]),
    ["echo: task", "stream: TASK", "echo: task"]);
  assert.equal(await execute(), "echo: task");
  assert.deepEqual(executor.workers, before);
  for (const runtime of ["deepseek", "codex", "claude", "fake-echo", "fake-stream"]) {
    executor.validateRuntime(writer.id, runtime);
    assert.throws(() => executor.validateRuntime(web.id, runtime));
    await assert.rejects(executor.execute({ workerId: web.id, runtimeOverride: runtime, goal: "no" }, signal, assert.fail));
  }
  for (const value of ["inherit", "toString", "CUSTOM", ["claude"], null]) {
    assert.throws(() => executor.validateRuntime(writer.id, value));
  }
  assert.equal(executor.canContinue({ ...web, workerId: web.id, status: "succeeded", sessionId: "x", sessionScope: "y" }), false);
});

test("existing plans migrate, replay compares the selected runtime and only a disconnected task is interrupted", async t => {
  const app = await fixture(t);
  const prior = (await app.start()).jobs.enqueueBatch([{ key: "old", goal: "legacy", etaMinutes: 2 }]);
  await app.stop();
  const db = new DatabaseSync(app.path);
  db.exec("ALTER TABLE job_plans DROP COLUMN runtimeOverride");
  db.close();
  const { jobs } = await app.start();
  assert.deepEqual(jobs.list(), prior);
  const task = { key: "once", goal: "proofread", workerId: "writer", runtimeOverride: "claude" };
  const [first, second] = jobs.enqueueBatch([task, { ...task, key: "another", runtimeOverride: "fake-stream" }], "trace");
  assert.deepEqual(jobs.enqueueBatch([task], "trace"), [first]);
  assert.throws(() => jobs.enqueueBatch([{ ...task, runtimeOverride: "deepseek" }], "trace"));
  assert.throws(() => jobs.enqueueBatch([{ ...task, key: "valid" }, { ...task, key: "invalid", runtimeOverride: "inherit" }]));
  assert.equal(jobs.latestId(), 3);
  assert.ok(jobs.claim(first.id) && jobs.claim(second.id));
  jobs.bindSession(first.id, "checkpoint", "scope");
  assert.ok(jobs.interrupt(first.id));
  assert.equal(jobs.interrupt(first.id), false);
  assert.equal(jobs.interrupt("j1"), false);
  assert.equal(jobs.get(first.id).status, "interrupted");
  assert.equal(jobs.get(first.id).sessionId, "checkpoint");
  assert.equal(jobs.get(second.id).status, "running");
  assert.ok(jobs.finish(second.id, "succeeded", "done"));
  assert.equal(jobs.interrupt(second.id), false);
});

test("a one-off Claude Worker uses its own workspace under PA and resumes there across restarts", async t => {
  const app = await fixture(t);
  const original = process.env.PATH;
  const mock = new URL("./fixtures/m2-runtime.mjs", import.meta.url).href;
  await writeFile(join(app.dir, "claude"), [
    "#!/usr/bin/env node",
    `require("node:assert/strict").equal(process.cwd(), ${JSON.stringify(join(app.dir, "workers", writer.id))});`,
    `import(${JSON.stringify(mock)});`,
  ].join("\n"), { mode: 0o700 });
  process.env.PATH = [app.dir, dirname(process.execPath)].join(delimiter);
  t.after(() => { process.env.PATH = original; });
  async function run({ jobs, executor }, job) {
    assert.ok(jobs.claim(job.id));
    const result = await executor.execute(job, signal, (id, scope) => jobs.bindSession(job.id, id, scope));
    assert.ok(jobs.finish(job.id, "succeeded", result));
    return jobs.get(job.id);
  }
  const first = await app.start();
  const request = { goal: "first", workerId: writer.id, key: "first", runtimeOverride: "claude" };
  const [job] = first.jobs.enqueueBatch([request], "t1");
  assert.equal(first.executor.canContinue(job), false);
  const completed = await run(first, job);
  assert.equal(completed.output, "ok");
  assert.equal(first.executor.canContinue(completed), true);
  assert.equal(first.executor.canContinue({ ...completed, workerId: undefined }), false);
  assert.equal(first.executor.canContinue({ ...completed, runtimeOverride: "codex" }), false);
  assert.equal(first.executor.canContinue({ ...completed, workerId: "web" }), false);
  assert.equal(await first.executor.execute({ workerId: writer.id, goal: "ordinary" }, signal, assert.fail), "parent: ordinary");
  await app.stop();
  const moved = await app.start(dirname(app.dir));
  assert.equal(moved.executor.canContinue(completed), false);
  assert.throws(() => moved.executor.validateResume(completed), /original Worker/);
  await app.stop();
  const restored = await app.start();
  assert.deepEqual(restored.jobs.get(job.id), completed);
  const follow = { key: "second", goal: "next", continueFrom: completed.id };
  assert.throws(() => restored.jobs.enqueueBatch([{ ...follow, runtimeOverride: "codex" }], "t2"));
  const [next] = restored.jobs.enqueueBatch([follow], "t2");
  assert.equal(next.runtimeOverride, "claude");
  assert.equal(next.workerId, writer.id);
  assert.equal(next.sessionId, completed.sessionId);
  assert.equal((await run(restored, next)).output, "continued");
  assert.equal(restored.executor.workers[0].runtime, "inherit");
});

test("only the effective PA workspace reaches an inherited Worker when the runtime changes", async t => {
  const { dir } = await fixture(t);
  const source = profile("executor-local", { id: "store-sqlite", config: { path: ":memory:" } },
    { id: "runtime-claude", config: { cwd: dir, command: "private-launcher" } });
  const prefs = new Preferences(source, true);
  const workerConfig = () => prefs.build().plugins.find(p => p.id === "executor-workers").config;
  assert.equal(workerConfig().inheritedCwd, dir);
  assert.doesNotMatch(JSON.stringify(workerConfig()), /private-launcher/);
  assert.deepEqual(prefs.restrictedLauncher(), { command: "private-launcher" });
  prefs.save({ ...prefs.read().settings, pa: { runtime: "deepseek", cwd: dirname(dir) } });
  assert.equal(workerConfig().inheritedCwd, dir);
  assert.deepEqual(prefs.restrictedLauncher(), { command: "private-launcher" });
  prefs.activate();
  assert.equal(workerConfig().inheritedCwd, dirname(dir));
  assert.deepEqual(prefs.restrictedLauncher(), { provider: "deepseek-account" });
});

test("new inherited sessions use per-member directories while older sessions resume in their original workspace", async t => {
  const app = await fixture(t);
  const { executor } = await app.start();
  const job = { workerId: writer.id, goal: "edit" };
  const old = { ...job, sessionId: "existing", status: "succeeded",
    sessionScope: JSON.stringify(["worker", writer.id, "inherit", ["script", "local"]]) };
  assert.ok(executor.canContinue(old));
  await executor.execute(old, signal, assert.fail);
  await executor.execute(job, signal, assert.fail);
  assert.deepEqual(app.directories, [app.dir, join(app.dir, "workers", writer.id)]);
  await app.stop();
  const custom = join(app.dir, "workers");
  const changed = await app.start(app.dir, { ...writer, cwd: custom });
  assert.equal(changed.executor.canContinue(old), false);
  await changed.executor.execute(job, signal, assert.fail);
  assert.equal(app.directories.at(-1), custom);
});
