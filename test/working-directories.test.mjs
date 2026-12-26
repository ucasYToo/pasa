import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse, sep } from "node:path";
import { test } from "node:test";
import { prepareWorkerDirectory } from "@pasa/executor-workers";
import { launch, mockClaude } from "./web-host.mjs";

test("the directory picker browses the service host and stores dynamic defaults separately from overrides", async t => {
  const root = await realpath(await mockClaude(t, 'const result = "上线了";'));
  const project = join(root, "资料 & 草稿");
  await mkdir(project);
  for (const name of ["版本10", "版本2", ".hidden"]) await mkdir(join(project, name));
  const file = join(project, "private.txt");
  await writeFile(file, "private body");
  await symlink(file, join(project, "file-link"));
  await symlink(join(project, "版本2"), join(project, "alias"), "dir");
  await symlink(join(project, "absent"), join(project, "broken"));
  const app = await launch(root, t.signal);
  const list = (path, status) => app.api("directories?" + new URLSearchParams({ path }), undefined, status);
  try {
    const listing = await list("~/资料 & 草稿");
    assert.equal(listing.path, project);
    assert.equal(listing.parent, root);
    assert.equal(listing.launch, root);
    assert.equal(listing.home, root);
    assert.deepEqual(listing, await list("资料 & 草稿"));
    assert.equal((await list(parse(root).root)).parent, null);
    assert.deepEqual(new Set(listing.entries.map(item => item.name)), new Set(["版本10", "版本2", ".hidden", "alias"]));
    assert.deepEqual(listing.entries.filter(e => e.name.startsWith("版本")).map(e => e.path),
      [join(project, "版本2"), join(project, "版本10")]);
    for (const bad of [file, "missing", "invalid\0path"]) {
      const { error } = await list(bad, 400);
      assert.doesNotMatch(error, /private|missing|invalid|ENOENT/);
    }
    const { settings, workspaces } = await app.api("settings");
    assert.deepEqual(workspaces, { template: root, pa: root, workers: join(root, "workers"),
      activeWorkers: { default: join(root, "workers", "default") }, separator: sep });
    const worker = settings.workers[0];
    assert.equal(worker.runtime, "inherit");
    await app.api("settings", { ...settings, workers: [{ ...worker, cwd: file }] }, 400);
    await app.api("settings", { ...settings, pa: { ...settings.pa, cwd: "missing" } }, 400);
    settings.pa.cwd = "~/资料 & 草稿";
    const pending = await app.api("settings", settings);
    assert.equal(pending.workspaces.workers, join(project, "workers"));
    assert.deepEqual(pending.workspaces.activeWorkers, workspaces.activeWorkers);
    assert.equal(pending.settings.pa.cwd, project);
    assert.equal(pending.settings.workers[0].cwd, "");
    await assert.rejects(stat(join(project, "workers")), { code: "ENOENT" });
    await app.apply();
    const skill = join(project, "workers", worker.id, ".claude/skills/pasa-memory/SKILL.md");
    assert.match(await readFile(skill, "utf8"), /pasa-memory/);
    assert.equal((await app.api("settings")).active.workers[0].cwd, "");
    assert.equal(await readFile(file, "utf8"), "private body");
  } finally { await app.stop(); }
});

test("automatic directories are distinct and never replace a file or follow a symlink", async t => {
  const root = await mkdtemp(join(tmpdir(), "pasa-dirs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = id => prepareWorkerDirectory(root, { id, cwd: "" });
  const parent = join(root, "workers");
  await symlink(root, parent, "dir");
  assert.throws(() => dir("writer"));
  await rm(parent);
  assert.equal(dir("writer"), join(parent, "writer"));
  assert.equal(dir("editor"), join(parent, "editor"));
  await writeFile(join(dir("writer"), "work"), "keep");
  assert.equal(await readFile(join(dir("writer"), "work"), "utf8"), "keep");
  await writeFile(join(parent, "file"), "keep");
  await symlink(root, join(parent, "linked"), "dir");
  for (const id of ["file", "linked", ".", "..", "a/../../b"]) assert.throws(() => dir(id));
  assert.equal(await readFile(join(parent, "file"), "utf8"), "keep");
});
