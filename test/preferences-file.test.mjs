import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { preferenceFile } from "../packages/store-sqlite/dist/preferences-file.js";

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), "pasa-preferences-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "pa");
  await mkdir(directory);
  return { root, directory, file: join(directory, "preferences.json") };
}

const pairs = store => store.list().map(({ key, value }) => [key, value]);

test("saves editable strings and never restores forgotten keys", async t => {
  const { directory, file } = await workspace(t);
  const store = preferenceFile(directory);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {});
  assert.equal((await stat(file)).mode & 0o077, 0);
  store.set("tone", "轻松");
  store.set("format", "notes\nsummary");
  assert.deepEqual(pairs(store), [["format", "notes\nsummary"], ["tone", "轻松"]]);
  assert.ok(store.list().every(row => row.updatedAt > 0));
  assert.equal(store.forget("tone"), true);
  assert.equal(store.forget("tone"), false);
  store.forget("format");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {});
  assert.deepEqual(preferenceFile(directory).list(), []);
  await rm(file);
  assert.deepEqual(preferenceFile(directory).list(), []);
});

test("prefers an existing file, picks up edits and treats special keys as data", async t => {
  const { directory, file } = await workspace(t);
  await writeFile(file, '{"a":"first"}');
  const store = preferenceFile(directory);
  assert.deepEqual(pairs(store), [["a", "first"]]);
  await writeFile(file, '{"__proto__":"text","a":"revised"}');
  store.set("constructor", "value");
  assert.deepEqual(pairs(store), [["__proto__", "text"], ["a", "revised"], ["constructor", "value"]]);
});

test("invalid manual edits cannot be overwritten by set or forget", async t => {
  const { directory, file } = await workspace(t);
  const store = preferenceFile(directory);
  for (const bad of ["{broken", "[]", "null", '{"a":42}']) {
    await writeFile(file, bad);
    assert.throws(() => store.set("a", "changed"), /preferences.json/);
    assert.throws(() => store.forget("a"), /preferences.json/);
    assert.equal(await readFile(file, "utf8"), bad);
  }
});

test("refuses linked files and role directories", async t => {
  const { directory, file, root } = await workspace(t);
  const other = join(root, "other.json");
  await writeFile(other, '{"a":"unchanged"}');
  await symlink(other, file);
  const store = preferenceFile(directory);
  assert.throws(() => store.list(), /preferences.json/);
  assert.throws(() => store.set("a", "changed"), /preferences.json/);
  assert.equal(await readFile(other, "utf8"), '{"a":"unchanged"}');
  const linked = join(root, "linked");
  await symlink(directory, linked, "dir");
  assert.throws(() => preferenceFile(linked), /PA directory/);
});
