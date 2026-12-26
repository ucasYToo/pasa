import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readCore, searchMemory } from "../packages/cli/dist/layered-memory.js";

function notebook(t) {
  const base = mkdtempSync(join(tmpdir(), "pasa-notebook-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "memory");
  function write(path, text) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return { root, write };
}

test("only core loads at startup, keywords search notes, raw needs its explicit path", t => {
  const { root, write } = notebook(t);
  assert.equal(readCore(root), "");
  assert.deepEqual(searchMemory(root, ""), []);
  write("core.md", "周三是读书会");
  write("notes/club/计划.md", "读书会在 Orchard 举行");
  write("raw/club/发言 01.md", "读书会原文");
  write("notes/club/账单.txt", "读书会账单");
  write("other/杂记.md", "读书会活动");
  assert.equal(readCore(root), "周三是读书会");
  const notes = [{ path: "notes/club/计划.md", text: "读书会在 Orchard 举行" }];
  assert.deepEqual(searchMemory(root, "读书会"), [{ path: "core.md", text: readCore(root) }, ...notes]);
  for (const q of [" orchard ", "计划", "notes/club/计划.md", "memory/notes/club/计划.md"]) {
    assert.deepEqual(searchMemory(root, q), notes);
  }
  assert.deepEqual(searchMemory(root, "原文"), []);
  assert.deepEqual(searchMemory(root, "raw/club/发言 01.md"), [{ path: "raw/club/发言 01.md", text: "读书会原文" }]);
  write("core.md", "周四是读书会");
  assert.equal(readCore(root), "周四是读书会");
  assert.deepEqual(searchMemory(root, "core.md"), [{ path: "core.md", text: "周四是读书会" }]);
});

test("queries stay inside the role's memory layers and skip symlinks", t => {
  const { root, write } = notebook(t);
  write("../sibling/core.md", "not shared");
  write("notes/.draft.md", "not shared");
  write("raw/original.md", "not shared");
  const outside = join(root, "../sibling");
  symlinkSync(join(outside, "core.md"), join(root, "core.md"));
  symlinkSync(outside, join(root, "notes/link"), "dir");
  symlinkSync(join(outside, "core.md"), join(root, "notes/link.md"));
  symlinkSync(outside, join(root, "../alias"), "dir");
  assert.equal(readCore(root), "");
  assert.equal(readCore(join(root, "../alias")), "");
  assert.equal(readCore(join(root, "../alias") + "/"), "");
  for (const q of ["shared", "notes/link.md", "notes/link/core.md", "../sibling/core.md",
    "notes/../../sibling/core.md", "notes/../raw/original.md", "notes/..\\raw/original.md",
    "notes/.draft.md", "/raw/original.md", join(root, "raw/original.md")]) {
    assert.deepEqual(searchMemory(root, q), [], q);
  }
});

test("limits startup and retrieval size and centers matching passages", t => {
  const { root, write } = notebook(t);
  write("core.md", "x".repeat(10_000));
  for (let i = 0; i < 6; i++) write("notes/" + i + ".md", "x".repeat(2000) + "灯塔" + "y".repeat(2000));
  assert.equal(readCore(root).length, 4000);
  const matches = searchMemory(root, "灯塔");
  assert.equal(matches.length, 3);
  for (const { text } of matches) {
    assert.match(text, /灯塔/);
    assert.ok(text.length <= 1000);
  }
});
