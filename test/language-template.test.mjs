import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("language template exports English UI keys without running the host or rendering user data", () => {
  const script = fileURLToPath(new URL("../scripts/language-template.mjs", import.meta.url));
  const output = execFileSync(process.execPath, [script], { cwd: tmpdir(), encoding: "utf8" });
  const { messages, ...metadata } = JSON.parse(output);
  assert.deepEqual(metadata, { version: 1, locale: "fr", name: "Français" });
  const keys = Object.keys(messages);
  assert.deepEqual(keys, [...keys].sort());
  assert.ok(Object.values(messages).every(value => value === ""));
  assert.ok(keys.every(key => key && !key.includes("${")));
  for (const key of [
    "Main navigation", "Invalid settings.", "Astronaut",
    "Watch active tasks and recent changes. Alert me to blockers, risks and decisions I need to make.",
    "Add a Worker named “{0}” to {1}.", "{0} / {1} events", "{0} step", "{0} steps",
    "Restore v{0} of “{1}” as a new version? Prior versions are kept.",
  ]) assert.equal(messages[key], "", key);

  const sample = JSON.parse(readFileSync(new URL("../examples/languages/fr.json", import.meta.url), "utf8"));
  const placeholders = text => (text.match(/\{\d+\}/g) || []).sort();
  for (const [key, value] of Object.entries(sample.messages)) {
    assert.ok(Object.hasOwn(messages, key), "Stale French example key: " + key);
    assert.deepEqual(placeholders(value), placeholders(key));
  }
});
