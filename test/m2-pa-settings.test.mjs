import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Preferences } from "../packages/cli/dist/settings.js";
import { profile } from "./fixtures.mjs";

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-pa-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const source = (runtime, path = ":memory:") => profile(
  { id: "assistant", config: { timeoutMs: 27000 } },
  { id: "store-sqlite", config: { path } },
  runtime,
  "core", "executor-local",
);
const selected = prefs => prefs.build().plugins.filter(p => p.id.startsWith("runtime-"));
const save = (prefs, pa) => prefs.save({ ...prefs.read().settings, pa });
const inherit = { runtime: "inherit", cwd: "" };

test("PA inherits the entire launch template and exposes only its runtime and configured directory", async t => {
  const cwd = await workspace(t);
  const runtime = { id: "runtime-deepseek", config: {
    provider: "deepseek-official", model: "custom-model", command: "local-launcher",
  } };
  const prefs = new Preferences(source(runtime), true);
  const original = structuredClone(runtime);
  const info = prefs.read();
  assert.deepEqual(info.paTemplate, { runtime: "deepseek", cwd: "" });
  assert.deepEqual(info.settings.pa, inherit);
  assert.doesNotMatch(JSON.stringify(info), /local-launcher|deepseek-official|custom-model/);
  assert.deepEqual(selected(prefs), [original]);
  const draft = save(prefs, { runtime: "inherit", cwd });
  assert.ok(draft.pending);
  assert.deepEqual(selected(prefs), [original]);
  prefs.activate();
  assert.deepEqual(selected(prefs), [{ ...runtime, config: { ...original.config, cwd } }]);
  assert.equal(prefs.build().plugins.find(p => p.id === "assistant").config.timeoutMs, 27000);
  prefs.rollback(draft.active);
  assert.deepEqual(selected(prefs), [original]);
  assert.ok(prefs.read().pending);
  assert.deepEqual(runtime, original);
});

test("explicit built-in selections reuse only the configured cwd, never the template launcher or secrets", async t => {
  const cwd = await workspace(t);
  const runtime = { id: "runtime-claude", config: {
    cwd, command: "private-launcher", args: ["private-argument"], token: "private-token",
  } };
  const config = source(runtime, join(cwd, "test.sqlite"));
  config.plugins.unshift({ id: "runtime-codex", enabled: false });
  const prefs = new Preferences(config, true);
  assert.deepEqual(prefs.read().paTemplate, { runtime: "claude", cwd });
  for (const name of ["deepseek", "codex", "claude"]) {
    save(prefs, { runtime: name, cwd: "" });
    prefs.activate();
    assert.deepEqual(selected(prefs), [{ id: "runtime-" + name, config: name === "deepseek"
      ? { cwd, provider: "deepseek-account" } : { cwd } }]);
    assert.deepEqual(prefs.build().plugins.slice(0, 4).map(p => p.id),
      ["assistant", "store-sqlite", "runtime-" + name, "core"]);
    assert.doesNotMatch(JSON.stringify(prefs.read()), /private-/);
    assert.doesNotMatch(await readFile(prefs.file, "utf8"), /private-/);
  }
  save(prefs, inherit);
  prefs.activate();
  assert.deepEqual(selected(prefs), [runtime]);
});

test("legacy sidecars and page saves preserve the current PA choice; inherit restores the original fake", async t => {
  const cwd = await workspace(t);
  const fake = { id: "runtime-fake-stream", config: { delayMs: 5 } };
  const config = source(fake, join(cwd, "test.sqlite"));
  const initial = new Preferences(config, true);
  const { pa, ...legacy } = initial.read().settings;
  await writeFile(initial.file, JSON.stringify(legacy));
  const prefs = new Preferences(config, true);
  assert.equal(prefs.read().error, undefined);
  assert.deepEqual(prefs.read().settings.pa, inherit);
  assert.deepEqual(prefs.read().paTemplate, { runtime: "fake-stream", cwd: "" });
  const override = { runtime: "codex", cwd };
  save(prefs, override);
  legacy.shadow.dailyBudget = 7;
  assert.deepEqual(prefs.save(legacy).settings.pa, override);
  assert.deepEqual(selected(prefs), [fake]);
  const restored = new Preferences(config, true);
  assert.deepEqual(selected(restored), [{ id: "runtime-codex", config: { cwd } }]);
  assert.equal(restored.read().active.shadow.dailyBudget, 7);
  save(restored, inherit);
  restored.activate();
  assert.deepEqual(selected(restored), [fake]);
});

test("PA rejects unsupported settings and missing workspaces before replacing the active runtime", async t => {
  const cwd = await workspace(t);
  const file = join(cwd, "file");
  await writeFile(file, "");
  const prefs = new Preferences(source("runtime-fake-echo"), true);
  for (const pa of [
    null, [], {}, { runtime: "codex" }, { runtime: "inherit", cwd },
    { runtime: "fake-echo", cwd: "" }, { runtime: "external", cwd: "" },
    { runtime: "codex", command: "custom", cwd: "" }, { ...inherit, args: [] },
    { runtime: "deepseek", cwd: "", provider: "deepseek-official" },
    ...[file, join(cwd, "missing"), "\0", 123].map(cwd => ({ runtime: "claude", cwd })),
  ]) assert.throws(() => save(prefs, pa), /PA/);
  assert.equal(prefs.read().pending, false);
  save(prefs, { runtime: "deepseek", cwd });
  await rm(cwd, { recursive: true });
  assert.throws(() => prefs.activate(), /工作目录/);
  assert.deepEqual(selected(prefs), [{ id: "runtime-fake-echo" }]);
});

test("unrecognized runtime templates remain under the control of their plugins", async t => {
  const cwd = await workspace(t);
  const runtime = { id: "runtime-external", config: { cwd: "private-option", command: "private-launcher" } };
  const prefs = new Preferences(source(runtime), true);
  assert.deepEqual(prefs.read().paTemplate, { runtime: "external", cwd: "" });
  assert.doesNotMatch(JSON.stringify(prefs.read()), /private-/);
  assert.throws(() => save(prefs, { runtime: "codex", cwd: "" }), /启动模板/);
  assert.throws(() => save(prefs, { runtime: "inherit", cwd }), /内置/);
  save(prefs, inherit);
  prefs.activate();
  assert.deepEqual(selected(prefs), [runtime]);
});
