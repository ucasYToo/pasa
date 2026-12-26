import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { findingEvent, goalsKey, goalsPlugin } from "@pasa/shadow-goals";
import { plugin, profile } from "./fixtures.mjs";

async function harness(t, config = {}) {
  const directory = await mkdtemp(join(tmpdir(), "pasa-goals-"));
  const workspace = join(directory, "workspace");
  const path = join(directory, "state", "goals.sqlite");
  const file = join(workspace, "release.md");
  await mkdir(workspace);
  await writeFile(file, "stable 1.0\n");
  const events = [];
  const monitor = plugin("monitor", {
    setup(ctx) {
      ctx.on(findingEvent, event => { events.push(event); });
    },
  });
  const kernel = new Kernel([goalsPlugin, monitor]);
  t.after(async () => {
    await kernel.stop();
    await rm(directory, { recursive: true });
  });
  const options = { path, workspace, intervalMs: 0, cooldownMs: 0, ...config };
  const restart = async (change = {}) => {
    await kernel.stop();
    await kernel.start(profile({ id: "shadow-goals", config: { ...options, ...change } }, "monitor"));
    return kernel.get(goalsKey);
  };
  return { goals: await restart(), restart, kernel, workspace, path, file, directory, events };
}

test("opt-in keyword research ignores unrelated edits, captures evidence without source text, delivers once", async (t) => {
  const { goals, file, path, restart, events } = await harness(t);
  const messages = [];
  const notify = (item) => { messages.push(item.id); };
  goals.start(notify);
  const secret = "not-for-goals-storage";
  await writeFile(file, "pre-release\nstable 1.0\n");
  assert.deepEqual(await goals.check(), []);
  const goal = goals.watch("release.md", "STABLE");
  assert.deepEqual(goals.watch("./release.md", "stable"), goal);
  assert.deepEqual(await goals.check(), []);
  await writeFile(file, "prerelease\nnews\nstable 1.0\n");
  const [ordinary] = await goals.check();
  assert.equal(ordinary.delivery, "silent");
  assert.equal(ordinary.important, false);
  assert.deepEqual(messages, []);
  await writeFile(file, `stable 2.0 ${secret}\n`);
  const [checks, concurrent] = await Promise.all([goals.check(), goals.check()]);
  assert.deepEqual(checks, concurrent);
  const [news] = checks;
  assert.equal(news.important, true);
  assert.equal(news.delivery, "sent");
  assert.equal(news.goalId, goal.id);
  assert.match(news.reason, /内容/);
  assert.match(news.evidence, /3 → 1/);
  assert.equal(JSON.stringify(news).includes(secret), false);
  await writeFile(file, `stable 2.0 ${secret}\n`);
  assert.deepEqual(await goals.check(), []);
  const reopened = await restart();
  reopened.start(notify);
  assert.deepEqual(await reopened.check(), []);
  assert.deepEqual(messages, [news.id]);
  assert.deepEqual(events, [{ id: ordinary.id, traceId: ordinary.traceId, important: false },
    { id: news.id, traceId: news.traceId, important: true }]);
  assert.deepEqual(reopened.history(goal.id), [news, ordinary]);
  assert.equal((await readFile(path)).includes(secret), false);
  await writeFile(file, "only pre-release\n");
  const [removed] = await reopened.check();
  assert.equal(removed.important, true);
  assert.match(removed.summary, /1 行变为 0 行/);
});

test("budget and cooldown survive restart and compare the latest source once eligible", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const { goals, file, restart } = await harness(t, { cooldownMs: 100, dailyBudget: 2 });
  goals.watch("release.md", "stable");
  await writeFile(file, "stable 2\n");
  await goals.check();
  assert.equal(goals.list()[0].deferredUntil, 1_100);
  await writeFile(file, "stable 3\n");
  t.mock.timers.tick(99);
  assert.deepEqual(await goals.check(), []);
  await writeFile(file, "stable 4\nstable 4.1\n");
  t.mock.timers.tick(1);
  const [merged] = await goals.check();
  assert.match(merged.summary, /1 行变为 2 行/);
  assert.equal(goals.list()[0].remainingToday, 0);
  const reopened = await restart();
  assert.equal(reopened.list()[0].deferredUntil, 86_400_000);
  await writeFile(file, "stable 5\n");
  t.mock.timers.tick(1_000);
  assert.deepEqual(await reopened.check(), []);
  t.mock.timers.tick(86_400_000);
  assert.equal((await reopened.check()).length, 1);
  assert.equal(reopened.list()[0].remainingToday, 1);
});

test("pause cancels pending delivery, resume takes a fresh baseline, revoke removes records and never reuses IDs", async (t) => {
  const { goals, file, restart } = await harness(t);
  const { id } = goals.watch("release.md", "stable");
  await writeFile(file, "stable 2\n");
  await goals.check();
  assert.equal(goals.history()[0].delivery, "pending");
  assert.equal(goals.pause(id).enabled, false);
  assert.equal(goals.history()[0].delivery, "cancelled");
  const reopened = await restart();
  const messages = [];
  reopened.start((f) => { messages.push(f.id); });
  await writeFile(file, "stable 3\n");
  assert.deepEqual(await reopened.check(), []);
  assert.equal(reopened.watch("release.md", "stable").enabled, false);
  assert.equal(reopened.resume(id).enabled, true);
  assert.deepEqual(await reopened.check(), []);
  assert.deepEqual(messages, []);
  await writeFile(file, "stable 4\n");
  const [last] = await reopened.check();
  assert.deepEqual(messages, [last.id]);
  reopened.revoke(id);
  assert.deepEqual(reopened.list(), []);
  assert.deepEqual(reopened.history(), []);
  assert.throws(() => reopened.resume(id), /找不到/);
  assert.notEqual(reopened.watch("release.md", "stable").id, id);
});

test("unavailable sources and symlink replacement cannot expand an authorization", async (t) => {
  const { goals, workspace, directory, file, restart } = await harness(t);
  const other = join(directory, "other.md");
  await writeFile(other, "stable external\n");
  assert.throws(() => goals.watch("../other.md", "stable"), /工作区/);
  assert.throws(() => goals.watch(file, "stable"), /相对路径/);
  assert.throws(() => goals.watch("release.md", " "), /关键词/);
  await writeFile(join(workspace, "large"), Buffer.alloc(1024 * 1024 + 1));
  assert.throws(() => goals.watch("large", "stable"), /1 MiB/);
  goals.watch("release.md", "stable");
  await rm(file);
  await symlink(other, file);
  assert.deepEqual(await goals.check(), []);
  assert.match(goals.list()[0].problem, /暂不可读/);
  await rm(file);
  await writeFile(file, "stable 2\n");
  assert.equal((await goals.check()).length, 1);
  assert.equal(goals.list()[0].problem, null);
  await assert.rejects(restart({ workspace: directory }), (e) => /另一个工作区/.test(e.cause.message));
});

test("important delivery retries across restart with stable ID and rechecks revocations between callbacks", async (t) => {
  const { goals, file, restart } = await harness(t);
  const a = goals.watch("release.md", "stable");
  const b = goals.watch("release.md", "release");
  await writeFile(file, "stable release\n");
  goals.start(async () => { throw new Error("PA offline"); });
  const [first, second] = await goals.check();
  assert.equal(first.delivery, "pending");
  assert.equal(second.delivery, "pending");
  const reopened = await restart();
  const delivered = [];
  reopened.start(async (f) => {
    delivered.push(f.id);
    reopened.revoke(b.id);
  });
  await reopened.check();
  await reopened.check();
  assert.deepEqual(delivered, [first.id]);
  assert.equal(reopened.history(a.id)[0].delivery, "sent");
});

test("interval picks up real edits without manual checks and shutdown waits for in-flight notifications", { timeout: 5000 }, async (t) => {
  const { goals, file, kernel } = await harness(t, { intervalMs: 15 });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  goals.watch("release.md", "stable");
  goals.start(async (finding) => {
    started.resolve(finding);
    await release.promise;
  });
  await goals.check();
  await writeFile(file, "stable 2\n");
  // Keep the test process alive. The plugin timer is intentionally unreferenced.
  const timer = setTimeout(() => started.reject(new Error("poll timed out")), 3000);
  const finding = await started.promise;
  clearTimeout(timer);
  const stopping = kernel.stop();
  release.resolve();
  await stopping;
  assert.equal(finding.important, true);
});
