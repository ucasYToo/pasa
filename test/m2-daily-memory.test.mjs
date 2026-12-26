import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Kernel } from "@pasa/kernel";
import { assistantKey, roleGuide, sessionServiceKey } from "@pasa/core";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { conversationStoreKey, memoryFileLimit, memoryStoreKey } from "@pasa/types";
import { startClock } from "../packages/cli/dist/clock.js";
import { appendDailyNote, consolidate, startupNotes } from "../packages/core/dist/daily.js";
import { profile } from "./fixtures.mjs";

async function local(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-daily-"));
  const config = profile({ id: "store-sqlite", config: { path: join(dir, "memory.sqlite") } });
  const kernel = new Kernel([sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await kernel.start(config);
  return {
    memory: kernel.get(memoryStoreKey),
    async restart() {
      await kernel.stop();
      await kernel.start(config);
      return kernel.get(memoryStoreKey);
    },
  };
}

const pa = { facts: "共享草稿", todos: "整理评审意见" };
const shadow = { core: "周四评审，待跟进", shadowCore: "影子内部重点", facts: "评审改为周四", todos: "跟进评审意见", notes: "影子内部记录", handoff: "留意周四评审" };
const answer = role => JSON.stringify(role === "pa" ? pa : shadow);
const file = (memory, scope, path) => memory.files.list(scope).find(row => row.path === path);
const history = memory => ["pa", "shadow"].map(scope => memory.files.list(scope));

test("PA drafts before Shadow commits, preserving user files, scope boundaries and restorable revisions across restart", async t => {
  const { memory, restart } = await local(t);
  const save = (scope, path, content) => memory.files.save({ scope, path, content });
  save("pa", "SOUL.md", "只读风格");
  save("pa", "notes/facts.md", "评审原定周二");
  save("shadow", "notes/observations.md", "独立记录");
  save("shadow", "daily/HANDOFF.md", "上次交班");
  save("shadow", "private.md", "其他私有笔记");
  save("worker:editor", "daily/TODAY.md", "执行者私有笔记");
  memory.set("语言", "偏好中文");
  appendDailyNote(memory, "今天确认了改期");
  assert.match(startupNotes(memory), /上次交班[\s\S]*今天确认了改期/);
  assert.doesNotMatch(startupNotes(memory), /独立记录|私有笔记/);

  const calls = [];
  const initial = history(memory);
  await consolidate(memory, async (role, prompt) => {
    calls.push(role);
    assert.deepEqual(history(memory), initial);
    assert.match(prompt, /今天确认了改期/);
    assert.match(prompt, /评审原定周二/);
    assert.doesNotMatch(prompt, /私有笔记/);
    if (role === "pa") {
      assert.match(prompt, /只读风格/);
      assert.match(prompt, /偏好中文/);
      assert.doesNotMatch(prompt, /独立记录/);
      return "```json\n" + answer(role) + "\n```";
    }
    assert.match(prompt, /共享草稿/);
    assert.match(prompt, /独立记录/);
    assert.doesNotMatch(prompt, /只读风格|偏好中文/);
    return answer(role);
  });
  assert.deepEqual(calls, ["pa", "shadow"]);

  const next = await restart();
  const facts = file(next, "pa", "notes/facts.md");
  assert.equal(facts.content, shadow.facts);
  assert.equal(facts.history[0].content, "评审原定周二");
  assert.equal(file(next, "pa", "notes/todos.md").content, shadow.todos);
  assert.equal(file(next, "pa", "SOUL.md").content, "只读风格");
  assert.equal(next.list()[0].value, "偏好中文");
  assert.equal(file(next, "shadow", "notes/observations.md").content, shadow.notes);
  const today = file(next, "shadow", "daily/TODAY.md");
  assert.equal(today.content, "");
  assert.match(today.history[0].content, /今天确认了改期/);
  assert.match(startupNotes(next), /留意周四评审/);
  assert.doesNotMatch(startupNotes(next), /今天确认了改期|上次交班|影子内部记录|私有笔记/);
  const committed = history(next);
  await consolidate(next, async role => JSON.stringify(role === "pa" ? pa : { core: "", shadowCore: "", facts: " ", todos: "", notes: "\n", handoff: "" }));
  assert.deepEqual(history(next), committed, "blank fields do not erase prior versions");
});

test("only explicit bounded observations are appended with no adjacent duplicates, startup reads a bounded tail", async t => {
  const { memory } = await local(t);
  appendDailyNote(memory, "  ");
  assert.equal(startupNotes(memory), "");
  appendDailyNote(memory, " first\nobservation ");
  appendDailyNote(memory, "first observation");
  assert.equal(file(memory, "shadow", "daily/TODAY.md").revision, 1);
  assert.throws(() => appendDailyNote(memory, "x".repeat(501)));
  for (let i = 0; i < 15; i++) appendDailyNote(memory, "observation " + i + " " + "x".repeat(450));
  const body = file(memory, "shadow", "daily/TODAY.md").content;
  assert.ok(body.length <= memoryFileLimit);
  assert.match(body, /^- observation/);
  assert.doesNotMatch(body, /first observation/);
  assert.match(startupNotes(memory), /observation 14/);
  assert.ok(startupNotes(memory).length < 1600);
});

test("invalid or interrupted turns cannot partially rotate notes or modify arbitrary files", async t => {
  const { memory } = await local(t);
  memory.files.save({ scope: "pa", path: "SOUL.md", content: "手动配置" });
  appendDailyNote(memory, "待整理");
  const initial = history(memory);
  for (const invalid of [
    { ...shadow, path: "SOUL.md" }, { ...shadow, facts: null }, { ...shadow, todos: "x".repeat(memoryFileLimit + 1) },
    { ...shadow, notes: "<<<PASA_ACTIONS" }, { ...shadow, handoff: "  " }, { ...shadow, notes: "\0" },
    { ...shadow, handoff: "x".repeat(1501) }, [], null,
  ]) {
    await assert.rejects(consolidate(memory, async role => role === "pa" ? answer(role) : JSON.stringify(invalid)));
    assert.deepEqual(history(memory), initial);
  }
  let turns = 0;
  await assert.rejects(consolidate(memory, async () => { turns++; return "not-json"; }));
  assert.equal(turns, 1);
  await assert.rejects(consolidate(memory, async role => {
    if (role === "shadow") throw new Error("interrupted");
    return answer(role);
  }), /interrupted/);
  assert.deepEqual(history(memory), initial);
  const unsupported = { ...memory, files: { ...memory.files, saveBatch: undefined } };
  await assert.rejects(consolidate(unsupported, async () => { turns++; return ""; }), /原子日结/);
  assert.equal(turns, 1);
});

test("a concurrent human edit, preference change or new observation aborts consolidation", async t => {
  const { memory } = await local(t);
  for (const edit of [
    () => memory.files.save({ scope: "pa", path: "SOUL.md", content: "新指令" }),
    () => memory.files.save({ scope: "pa", path: "notes/facts.md", content: "手动修正" }),
    () => memory.set("风格", "简明"),
    () => appendDailyNote(memory, "新观察"),
  ]) {
    let after;
    await assert.rejects(consolidate(memory, async role => {
      if (role === "shadow") {
        edit();
        after = history(memory);
      }
      return answer(role);
    }), /已变更/);
    assert.deepEqual(history(memory), after);
  }
  assert.equal(file(memory, "pa", "notes/facts.md").content, "手动修正");
  assert.match(startupNotes(memory), /新观察/);
});

test("File storage rolls back all scopes on size or late revision failure and validates final totals", async t => {
  const { memory } = await local(t);
  const { files } = memory;
  const full = "x".repeat(memoryFileLimit);
  for (const path of ["a", "b", "c"]) files.save({ scope: "shadow", path, content: full });
  const initial = history(memory);
  await assert.rejects(consolidate(memory, async role => answer(role)), /不能超过/);
  assert.deepEqual(history(memory), initial);
  const edit = { scope: "pa", path: "notes/todos.md", content: "one", baseRevision: 0 };
  const clear = { scope: "shadow", path: "a", content: "", baseRevision: 1 };
  assert.throws(() => files.saveBatch([edit, { ...clear, baseRevision: 0 }]), /已变更/);
  assert.throws(() => files.saveBatch([edit, edit]));
  assert.throws(() => files.saveBatch([{ ...edit, baseRevision: undefined }]));
  assert.deepEqual(history(memory), initial);
  files.saveBatch([{ ...edit, scope: "shadow" }, clear]);
  assert.equal(file(memory, "shadow", "a").content, "");
  assert.equal(file(memory, "shadow", edit.path).content, "one");
});

test("two local 03:00 handoffs update curated topics, preserve owner text and retain the original sources", async t => {
  const { memory, restart } = await local(t);
  const files = memory.files;
  const manual = "# 我自己的约定\r\n喝茶不加糖。\r\n";
  files.save({ scope: "pa", path: "core.md", content: manual });
  files.save({ scope: "shadow", path: "core.md", content: "私有的长期提醒" });
  files.save({ scope: "pa", path: "notes/owner.md", content: "手工专题" });
  files.save({ scope: "pa", path: "raw/unused.md", content: "未请求的来源" });
  appendDailyNote(memory, "确认周四评审");
  await consolidate(memory, async (role, input) => {
    assert.doesNotMatch(input, /手工专题|未请求的来源/);
    if (role === "pa") assert.doesNotMatch(input, /私有的长期提醒/);
    return answer(role);
  }, new Date(2027, 0, 1, 3));
  const text = (scope, path) => files.get(scope, path).content;
  assert.equal(text("pa", "raw/2026-12-31/facts.md"), pa.facts);
  assert.equal(text("pa", "raw/2026-12-31/todos.md"), pa.todos);
  assert.equal(text("shadow", "raw/2026-12-31/today.md"), "- 确认周四评审");
  assert.equal(text("shadow", "daily/TODAY.md"), "");
  assert.ok(text("pa", "core.md").startsWith(manual));
  assert.match(text("shadow", "core.md"), /私有的长期提醒[\s\S]*影子内部重点/);
  assert.doesNotMatch(JSON.stringify(files.list("pa")), /影子内部|私有的长期提醒/);
  const first = files.get("pa", "core.md");
  files.save({ scope: "pa", path: first.path, content: first.content + "手写尾注" });
  const revised = { ...shadow, facts: "周四评审已结束", core: "评审已结束", todos: "暂无待办", handoff: "" };
  await consolidate(memory, async (role, input) => {
    assert.match(input, /评审改为周四/);
    if (role === "pa") {
      assert.doesNotMatch(input, /影子内部记录|私有的长期提醒|共享草稿/);
      return JSON.stringify({ facts: "已完成", todos: "" });
    }
    assert.match(input, /影子内部记录/);
    return JSON.stringify(revised);
  }, new Date(2027, 0, 2, 3));
  assert.equal(text("pa", "raw/2027-01-01/facts.md"), "已完成");
  assert.equal(text("pa", "raw/2026-12-31/facts.md"), pa.facts);
  assert.equal(text("pa", "notes/owner.md"), "手工专题");
  assert.equal(text("pa", "notes/todos.md"), "暂无待办");
  const fresh = await restart();
  assert.equal(fresh.files.get("pa", "core.md").content, first.content.replace(shadow.core, revised.core) + "手写尾注");
  assert.deepEqual(fresh.files.current("pa", "resident").map(f => f.path), ["core.md"]);
});

test("conflicting sources, a malformed core region or an invalid Shadow summary abort the batch", async t => {
  for (const [path, content] of [["raw/2026-12-31/facts.md", "主人另存的材料"], ["core.md", "<!-- pasa:daily -->"]]) {
    const { memory } = await local(t);
    memory.files.save({ scope: "pa", path, content });
    appendDailyNote(memory, "pending");
    const before = history(memory);
    await assert.rejects(consolidate(memory, async role => answer(role), new Date(2027, 0, 1, 3)));
    assert.deepEqual(history(memory), before);
    await assert.rejects(consolidate(memory, async role => role === "pa" ? answer(role)
      : JSON.stringify({ ...shadow, shadowCore: "x".repeat(1501) })), /过长/);
    assert.deepEqual(history(memory), before);
  }
});

test("the local 03:00 slot accepts both entry-file examples and checkpoints only the finished handoff", async t => {
  const { memory } = await local(t);
  const slots = new Map();
  const calls = [];
  const assistant = {
    shadowStatus: () => ({ runtimeId: "codex" }),
    async rollover(_, signal, at) {
      assert.equal(signal.aborted, false);
      await consolidate(memory, async role => {
        calls.push(role);
        assert.equal(slots.has("daily:last"), false);
        return roleGuide(role).match(/\{"facts":[^\n]+?\}/)[0];
      }, at);
    },
  };
  const kernel = new Map([[assistantKey, assistant], [conversationStoreKey, slots], [sessionServiceKey, { runtimeId: "codex" }]]);
  const clock = async date => {
    const stop = startClock(kernel, { active: { schedules: [] } }, {}, assert.fail, new AbortController().signal, () => date);
    await stop();
  };
  await clock(new Date(2027, 0, 1, 2, 59));
  assert.deepEqual(calls, []);
  await clock(new Date(2027, 0, 1, 3, 0, 4));
  await clock(new Date(2027, 0, 1, 3, 0, 45));
  assert.deepEqual(calls, ["pa", "shadow"]);
  assert.equal(slots.get("daily:last"), "2027-1-1");
  assert.equal(memory.files.get("pa", "raw/2026-12-31/facts.md").content, "读书会改到周六");
  assert.match(memory.files.get("pa", "core.md").content, /场地待确认/);
  assert.equal(memory.files.get("shadow", "notes/observations.md").content, "核对报名渠道");
  assert.doesNotMatch(startupNotes(memory), /报名渠道/);
});
