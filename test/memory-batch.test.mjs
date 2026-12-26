import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { localMemory } from "../packages/store-sqlite/dist/memory-files.js";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "pasa-memory-batch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "jobs.sqlite");
  const store = localMemory(database);
  const memory = scope => join(store.roleDirectory(scope), "memory");
  return { dir, database, files: store.files, memory };
}

const edit = (scope, path, content, baseRevision = 0) => ({ scope, path, content, baseRevision });

test("explicit memory reads and handoffs notice manual revisions without reading unrelated archives", t => {
  const { database, files, memory } = fixture(t);
  const path = "notes/book.md";
  const note = join(memory("pa"), path);
  mkdirSync(join(memory("pa"), "notes"), { recursive: true });
  writeFileSync(note, "first");
  // An unrelated link must neither be opened nor break a targeted lookup.
  linkSync(note, join(memory("pa"), "notes/linked.md"));
  assert.throws(() => files.get("pa", path), /ordinary file/);
  rmSync(note);
  writeFileSync(note, "first");
  linkSync(join(memory("pa"), "notes/linked.md"), join(memory("pa"), "notes/other.md"));
  assert.equal(files.get("pa", path).revision, 1);
  assert.equal(files.get("pa", "raw/absent.md"), undefined);
  assert.equal(existsSync(join(memory("pa"), "raw")), false);
  writeFileSync(note, "manual");
  assert.throws(() => files.saveBatch([edit("pa", path, "stale", 1)]), /已变更/);
  const current = files.get("pa", path);
  assert.equal(current.content, "manual");
  assert.equal(current.revision, 2);
  assert.ok(!("history" in current));
  files.saveBatch([edit("pa", path, "updated", 2), edit("shadow", "raw/day.md", "source")]);
  const next = localMemory(database).files;
  assert.equal(next.get("pa", path).revision, 3);
  assert.equal(next.get("shadow", "raw/day.md").content, "source");
  assert.deepEqual(next.current("pa", "resident"), []);
});

test("a new target never overwrites untracked handwritten bytes or follows a directory link", t => {
  const { files, dir, memory } = fixture(t);
  const pa = memory("pa");
  mkdirSync(pa);
  for (const [n, text] of ["manual", "x".repeat(4001), "y".repeat(17000), "bad\0data", Buffer.from([255])].entries()) {
    const path = n + ".md";
    writeFileSync(join(pa, path), text);
    assert.throws(() => files.saveBatch([edit("pa", path, "replace")]), TypeError);
    assert.deepEqual(readFileSync(join(pa, path)), Buffer.from(text));
  }
  symlinkSync(dir, join(pa, "notes"), "dir");
  for (const path of ["../outside.md", "/absolute.md", "notes/outside.md"]) {
    assert.throws(() => files.get("pa", path), TypeError);
    assert.throws(() => files.saveBatch([edit("pa", path, "outside")]), TypeError);
  }
  assert.equal(existsSync(join(dir, "outside.md")), false);
});

// Cut power at the actual rename boundary in an isolated child. No production
// test hooks or shared filesystem mocks are needed.
const child = `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const [database, mode] = process.argv.slice(1);
  const { localMemory } = await import(${JSON.stringify(new URL("../packages/store-sqlite/dist/memory-files.js", import.meta.url).href)});
  const files = localMemory(database).files;
  const move = fs.renameSync;
  fs.renameSync = (source, target) => {
    if (mode === "error" && target.endsWith("day.md")) throw Error("write failed");
    move(source, target);
    if ((mode === "partial" && target.endsWith("day.md")) ||
        (mode === "committed" && target.endsWith(".history.json"))) process.exit(77);
  };
  syncBuiltinESMExports();
  try {
    files.saveBatch([
      { scope: "pa", path: "core.md", content: "new", baseRevision: 1 },
      { scope: "shadow", path: "raw/day.md", content: "source", baseRevision: 0 },
      { scope: "shadow", path: "notes/book.md", content: "topic", baseRevision: 0 },
    ]);
  } catch (e) {
    if (mode !== "error" || e.message !== "write failed") throw e;
    process.exit(78);
  }
`;

for (const mode of ["error", "partial", "committed", "manual"]) {
  test("cross-role batch recovery · " + mode, t => {
    const { database, files, memory, dir } = fixture(t);
    files.saveBatch([edit("pa", "core.md", "old")]);
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", child, database, mode === "manual" ? "partial" : mode],
      { cwd: dir, env: { HOME: dir }, encoding: "utf8", timeout: 10_000 });
    assert.equal(result.status, mode === "error" ? 78 : 77, result.stderr);
    const journal = database + ".agents/.pending.json";
    assert.equal(existsSync(journal), mode !== "error");
    const core = join(memory("pa"), "core.md");
    if (mode === "manual") writeFileSync(core, "owner");
    const restored = localMemory(database).files;
    const committed = mode === "committed";
    const expected = committed ? "new" : mode === "manual" ? "owner" : "old";
    assert.equal(readFileSync(core, "utf8"), expected);
    assert.equal(restored.get("pa", "core.md").content, expected);
    assert.equal(restored.get("pa", "core.md").revision, expected === "old" ? 1 : 2);
    assert.equal(restored.get("shadow", "raw/day.md")?.content, committed ? "source" : undefined);
    assert.equal(restored.get("shadow", "notes/book.md")?.content, committed ? "topic" : undefined);
    assert.equal(existsSync(journal), false);
  });
}
