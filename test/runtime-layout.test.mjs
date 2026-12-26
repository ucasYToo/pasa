import assert from "node:assert/strict";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runtimeCatalog } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { runtimeProviderKey, withRuntimeModels } from "@pasa/types";
import { runtimeLayout } from "../packages/cli/dist/runtime-layout.js";
import { plugin, profile } from "./fixtures.mjs";

test("native workspace formats are independent of whether managed sessions allow skill discovery", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-layout-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const command = join(cwd, "codex.mjs");
  await copyFile(new URL("./fixtures/codex.mjs", import.meta.url), command);
  await chmod(command, 0o700);
  for (const [id, entry, skillRoots, discovery, instructionField] of [
    ["codex", "AGENTS.md", [".agents/skills"], "native", "developerInstructions"],
    ["claude", "CLAUDE.md", [".claude/skills"], "disabled", "--append-system-prompt"],
    ["deepseek", "AGENTS.md", [".dsh/skills", ".agents/skills"], "disabled", "personaPrefix"],
  ]) {
    const expected = { entry, skillRoots, discovery, instructionField };
    assert.deepEqual(runtimeLayout(id), expected);
    const runtime = runtimeCatalog[id];
    const kernel = new Kernel([runtime]);
    try {
      await kernel.start(profile({ id: runtime.manifest.id, config: { cwd, command } }));
      const provider = kernel.get(runtimeProviderKey);
      assert.equal(provider.workspace, runtime.workspace);
      assert.deepEqual(runtimeLayout(id, provider), expected);
    } finally { await kernel.stop(); }
  }
});

test("a third-party provider can declare a layout and override static defaults for its own runtime only", async () => {
  const workspace = { entry: "EXAMPLE.md", skillRoots: [".example/skills", ".agents/skills"], discovery: "native" };
  const custom = withRuntimeModels(plugin("runtime-example", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: "example", workspace,
        detect: assert.fail, open: assert.fail,
      });
    },
  }), { list: assert.fail, validate: assert.fail }, workspace);
  const kernel = new Kernel([custom]);
  try {
    await kernel.start(profile(custom.manifest.id));
    const provider = kernel.get(runtimeProviderKey);
    assert.deepEqual(runtimeLayout("example", provider), { ...custom.workspace, instructionField: "instructions" });
    assert.deepEqual(runtimeLayout("codex", provider), runtimeLayout("codex"));
    assert.equal(runtimeLayout("codex", { id: "codex", workspace }).entry, "EXAMPLE.md");
    assert.deepEqual(runtimeLayout("unknown", provider), {
      entry: "AGENTS.md", skillRoots: [], discovery: "disabled", instructionField: "instructions",
    });
    assert.deepEqual(runtimeLayout("__proto__"), runtimeLayout("unknown"));
  } finally { await kernel.stop(); }
});

test("reject unsafe paths before writing any workspace files", () => {
  const layout = workspace => runtimeLayout("other", { id: "other", workspace });
  for (const entry of ["", ".", "..", "../start.md", "/entry", "SOUL.md", ".git", "c:\\entry", "a/b", "test\n"]) {
    assert.throws(() => layout({ entry, skillRoots: [] }), TypeError);
  }
  for (const root of ["", "/tmp", "../skills", "dir/../out", ".Git/hooks", ".hg/hook", "a//b", "C:\\temp", null, 42]) {
    assert.throws(() => layout({ entry: "WELCOME.md", skillRoots: [root] }), TypeError);
  }
});
