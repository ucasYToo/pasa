import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { completedText, corePlugin, sessionServiceKey } from "@pasa/core";
import { Kernel } from "@pasa/kernel";
import { claudePlugin } from "@pasa/runtime-claude";
import { codexRuntimePlugin } from "@pasa/runtime-codex";
import { deepseekPlugin } from "@pasa/runtime-deepseek";
import { runtimeProviderKey } from "@pasa/types";
import { profile } from "./fixtures.mjs";

async function setup(t, plugin) {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-ephemeral-"));
  const command = join(cwd, "runtime.mjs");
  const fixture = plugin === codexRuntimePlugin ? "codex" : "m2-runtime";
  const target = new URL("./fixtures/" + fixture + ".mjs", import.meta.url);
  await writeFile(command, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const patch = args.includes("--patch") && args[args.indexOf("--patch") + 1];
writeFileSync("probe.json", JSON.stringify({ args, patch, overlay: patch && JSON.parse(readFileSync(patch)) }));
await import(${JSON.stringify(target.href)});
`, { mode: 0o700 });
  const kernel = new Kernel([plugin, corePlugin]);
  t.after(async () => { await kernel.stop(); await rm(cwd, { recursive: true, force: true }); });
  const config = { command, cwd, ...(plugin === deepseekPlugin && { provider: "deepseek-account" }) };
  await kernel.start(profile({ id: plugin.manifest.id, config }, "core"));
  return {
    sessions: kernel.get(sessionServiceKey), runtime: kernel.get(runtimeProviderKey),
    probe: async () => JSON.parse(await readFile(join(cwd, "probe.json"), "utf8")),
  };
}

const options = { ephemeral: true, tools: "none", model: "test-model", instructions: "fresh prompt" };

for (const plugin of [codexRuntimePlugin, claudePlugin, deepseekPlugin]) {
  test(plugin.manifest.id + " opens a fresh, single-use session for each isolated digest", async t => {
    const { sessions, runtime, probe } = await setup(t, plugin);
    const ids = new Set();
    for (let i = 0; i < 2; i++) {
      const text = plugin === codexRuntimePlugin ? "writer-probe" : "check";
      const events = await sessions.runTurn(text, undefined, { ...options, onOpen(id) { ids.add(id); } });
      if (plugin === codexRuntimePlugin) {
        assert.equal(JSON.parse(completedText(events)).system, options.instructions);
      } else {
        assert.equal(completedText(events), "ok");
        const { args, patch, overlay } = await probe();
        if (plugin === claudePlugin) {
          assert.ok(args.includes("--no-session-persistence"));
          assert.ok(!args.includes("--resume"));
        } else {
          const journal = overlay.find(item => item.id === "session-persistence-jsonl");
          assert.equal(journal.config.root, join(dirname(patch), "sessions"));
          assert.equal(overlay.find(item => item.id === "session-projection-cache").disabled, true);
          await assert.rejects(readFile(patch), { code: "ENOENT" });
        }
      }
    }
    assert.equal(ids.size, 2);
    await assert.rejects(sessions.runTurn("check", undefined, { ...options, keepAlive: true }), /ephemeral/);
    await assert.rejects(sessions.runTurn("check", undefined, { ...options, resumeId: [...ids][0] }), /ephemeral/);
    await assert.rejects(runtime.resume([...ids][0], options), /ephemeral/);
    const session = await runtime.open(options);
    const send = () => Array.fromAsync(session.send({ id: "turn", text: plugin === codexRuntimePlugin ? "writer-probe" : "check" }));
    try {
      await send();
      await assert.rejects(send(), /already used/);
    } finally { await session.close(); }
  });
}

test("a Codex server must confirm ephemerality before receiving a digest", async t => {
  const { sessions } = await setup(t, codexRuntimePlugin);
  const unconfirmed = { ephemeral: true, instructions: "unconfirmed", onOpen: assert.fail };
  await assert.rejects(sessions.runTurn("private", undefined, unconfirmed), /did not confirm/);
  const next = await sessions.runTurn("writer-probe");
  assert.equal(JSON.parse(completedText(next)).turns, 1);
});
