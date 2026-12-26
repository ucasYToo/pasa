import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin, localLookup, memorySkill, workerDayStart } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobStoreKey, memoryStoreKey, runtimeProviderKey, traceStoreKey } from "@pasa/types";
import { snapshot } from "../packages/cli/dist/host.js";
import { prepareMemorySkills } from "../packages/cli/dist/management.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { workerNotes } from "../packages/core/dist/memory.js";
import { paJobs, plugin, profile } from "./fixtures.mjs";

async function scratch(t) {
  const path = await mkdtemp(join(tmpdir(), "pasa-memory-skill-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

const member = id => ({ id, name: "worker-" + id, runtime: "inherit", cwd: "", instructions: "ROLE_" + id, timeoutMs: 0 });
const roster = workers => ({ id: "executor-workers", config: { defaultWorker: workers[0].id, workers } });
const storage = cwd => ({ id: "store-sqlite", config: { path: join(cwd, "jobs.sqlite") } });

test("daily notes select only this member's successful finals since the local 03:00 handoff", () => {
  const now = new Date(2028, 2, 1, 2, 59, 59);
  const start = workerDayStart(now);
  assert.equal(start, new Date(2028, 1, 29, 3).getTime());
  const after = new Date(2028, 2, 1, 3);
  assert.equal(workerDayStart(after), after.getTime());
  const success = (id, extra = {}) => ({
    id: "j" + id, workerId: "writer", status: "succeeded", goal: "准备春茶",
    output: "春茶方案 " + id, updatedAt: start + id, ...extra,
  });
  const jobs = [
    success(1, { updatedAt: start, output: "x".repeat(3000) + "银杏" + "x".repeat(3000) }),
    success(2, { updatedAt: start - 1 }), success(3, { workerId: "artist" }),
    success(4, { status: "failed" }), success(5, { output: " " }), success(6, { status: "cancelled" }),
    success(7), success(8), success(9, { updatedAt: start + 55 }), success(10),
  ];
  const read = (goal, date = now) => {
    const notes = workerNotes({ list: () => jobs }, "writer", goal, date);
    return JSON.parse(notes.slice(notes.indexOf("[")));
  };
  assert.deepEqual(read("查 j2 J3 #4 任务5 j6"), []);
  assert.deepEqual(read("回顾当天笔记 春茶，按时间排序").map(n => n.id), ["j9", "j10", "j8"]);
  assert.deepEqual(read("复核 #7 与 J10").map(n => n.id), ["j10", "j7"]);
  assert.deepEqual(read("回顾笔记 春茶", after), []);
  const [match] = read("检索笔记：银杏");
  assert.equal(match.id, "j1");
  assert.equal(match.truncated, true);
  assert.equal(match.text.length, 1000);
  assert.ok(match.text.includes("银杏"));
  assert.equal(workerNotes({ list: assert.fail }, "writer", "准备春茶", now), "");
});

test("a new Worker session retrieves its own daily result after restart without altering the persisted goal", async t => {
  const cwd = await scratch(t);
  const turns = [];
  let count = 0;
  const session = options => ({
    id: "id" + ++count, async close() {},
    async *send(turn) {
      turns.push({ role: turn.trace.actor, text: turn.text, ...options });
      if (turn.trace.actor === "pa") {
        const id = Number(/从 (\d+) 开始/.exec(turn.text)[1]);
        yield paJobs([{ id, workerId: id === 3 ? "editor" : "writer", goal: id === 1 ? "写稿" : "请回顾笔记 山茶" }]);
      } else yield { type: "completed", finalAnswer: count === 2 ? "山茶 PRIVATE_FIRST" : "完毕" };
    },
  });
  const runtime = plugin("script", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "script", detect: async () => ({ resume: false, interrupt: false }), open: async opts => session(opts),
      });
    },
  });
  const kernel = new Kernel([runtime, corePlugin, assistantPlugin, sqliteStorePlugin, workersPlugin]);
  t.after(() => kernel.stop());
  async function open() {
    await kernel.start(profile("script", "core", "assistant", storage(cwd), roster([member("writer"), member("editor")])));
    const pa = kernel.get(assistantKey);
    pa.start({ send() {}, onError: assert.fail });
    return async () => {
      await pa.chat("交办");
      await pa.idle();
    };
  }
  const dispatch = await open();
  const memory = kernel.get(memoryStoreKey);
  memory.files.save({ scope: "worker:writer", path: "reference.md", content: "PRIVATE_WRITER" });
  await dispatch();
  await kernel.stop();
  const again = await open();
  await again();
  await again();
  const [first, next, other] = turns.filter(t => t.role === "worker");
  assert.match(first.text, /PRIVATE_WRITER/);
  assert.match(next.text, /PRIVATE_WRITER.*\n.*PRIVATE_FIRST.*\n当前任务：请回顾笔记 山茶/);
  assert.doesNotMatch(other.text, /PRIVATE_/);
  assert.ok(turns.every(t => t.instructions.includes("pasa-memory")));
  assert.ok(turns.filter(t => t.role === "pa").every(t => t.tools === "none" && !t.text.includes("PRIVATE_")));
  const data = snapshot(kernel, []);
  assert.equal(data.workerDayStart, workerDayStart());
  assert.equal(data.jobs[1].goal, "请回顾笔记 山茶");
  assert.equal(data.jobs[0].output, "山茶 PRIVATE_FIRST");
  assert.deepEqual(kernel.get(memoryStoreKey).files.current("worker:writer").map(f => f.path), ["reference.md"]);
  assert.doesNotMatch(JSON.stringify(kernel.get(traceStoreKey).list()), /PRIVATE_|pasa-memory/);
  const store = kernel.get(memoryStoreKey);
  store.files.save({ scope: "pa", path: "daily/FACTS.md", content: "PA_FACT" });
  store.files.save({ scope: "shadow", path: "private.md", content: "SECRET j1" });
  const search = query => localLookup(kernel.get(jobStoreKey), store)(query, new AbortController().signal, store.files.current("shadow"));
  assert.deepEqual((await search("查 PA 记忆 daily/FACTS.md")).map(x => x.excerpt), ["PA_FACT"]);
  assert.deepEqual((await search("查 private.md")).map(x => x.excerpt), ["山茶 PRIVATE_FIRST"]);
});

test("workspace skill copies contain only static guidance and preserve existing or linked user directories", async t => {
  const root = await scratch(t);
  const dirs = ["claude", "codex", "deepseek", "outside", "linked"].map(name => join(root, name));
  for (const dir of dirs) await mkdir(dir);
  const [claude, codex, deepseek, outside, linked] = dirs;
  const env = new Preferences(profile({ id: "runtime-claude", config: { cwd: claude } }, storage(root),
    { id: "assistant", config: { paPrompt: "PRIVATE_PA" } },
    roster([member("writer"), { ...member("code"), runtime: "codex", cwd: codex },
      { ...member("notes"), runtime: "deepseek", cwd: deepseek },
      { ...member("other"), runtime: "codex", cwd: linked }])), false);
  const doc = (cwd, dir) => join(cwd, dir, "skills", "pasa-memory", "SKILL.md");
  await symlink(outside, join(linked, ".agents"), "dir");
  const warnings = [];
  const log = console.warn;
  try {
    console.warn = text => warnings.push(text);
    prepareMemorySkills(env, "claude");
    assert.equal(await readFile(doc(claude, ".claude"), "utf8"), memorySkill);
    assert.equal(await readFile(doc(join(claude, "workers", "writer"), ".claude"), "utf8"), memorySkill);
    assert.equal(await readFile(doc(codex, ".agents"), "utf8"), memorySkill);
    assert.equal(await readFile(doc(deepseek, ".dsh"), "utf8"), memorySkill);
    assert.match(memorySkill, /name: pasa-memory/);
    assert.doesNotMatch(memorySkill, /PRIVATE_|ROLE_|worker-writer/);
    await writeFile(doc(codex, ".agents"), "user skill");
    prepareMemorySkills(env, "claude");
    assert.equal(await readFile(doc(codex, ".agents"), "utf8"), "user skill");
    await assert.rejects(readFile(doc(linked, ".agents")), { code: "ENOENT" });
    assert.equal(warnings.length, 2);
  } finally { console.warn = log; }
});
