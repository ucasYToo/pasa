import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { launch, mockClaude, storedTraces } from "./web-host.mjs";
import { localMemory } from "../packages/store-sqlite/dist/memory-files.js";

// Use a real host and Claude's wire format. Only the model is simulated.
const script = String.raw`
const shadow = system.includes("name: pasa-inspect");
const data = input.startsWith("{") ? JSON.parse(input) : {};
const owner = system.includes("OWNER_TONE") && system.includes("ORCHARD_CORE");
const both = system + input;
const expected = owner && input.includes("<startup-message>") ? 1 : 0;
const sharedOnce = ["HANDOFF_UNIQUE", "TODAY_UNIQUE"].every(marker =>
  !system.includes(marker) && input.split(marker).length - 1 === expected);
let result = "INCORRECT_INPUT";
if (get("--tools") === "" && system.includes("CLAUDE.md") && !both.includes("RAW_PRIVATE")) {
  if (shadow && data.platformSettings?.pa.runtime === "claude" && data.platformSettings.shadow.reactive &&
      system.includes("SHADOW_CORE") && !system.includes("OWNER_TONE")) {
    if (data.request) result = JSON.stringify({note:""});
    else if (data.question && data.evidence.some(e => e.excerpt === "ORCHARD_NOTE") &&
      data.privateNotes.some(e => e.text === "ORCHARD_INTERNAL")) result = "verified";
  } else if (!shadow && sharedOnce && !/ORCHARD_INTERNAL|SHADOW_CORE|PRIVATE_OBSERVATION/.test(both)) {
    if (input.includes("<startup-message>") && !both.includes("ORCHARD_NOTE")) result = owner ? "reloaded" : "ready";
    else if (userText === "continue" && owner) result = "continued";
    else if (userText === "find" && owner && !both.includes("ORCHARD_NOTE")) {
      result = 'checking\n<<<PASA_ACTIONS_V2>>>\n{"shadow":{"key":"orchard","question":"PA 记忆 ORCHARD"}}\n<<<END_PASA_ACTIONS>>>';
    } else if (owner && data.shadowOpinion === "verified" && data.evidence.some(e =>
        e.source === "pa/memory/notes/fruit.md" && e.excerpt === "ORCHARD_NOTE")) result = "checked";
  }
}
`;

test("editor, role startup and Shadow consult share one local folder, with a private notebook", async t => {
  const cwd = await mockClaude(t, script);
  const app = await launch(cwd, t.signal);
  try {
    await app.state(s => s.messages.some(m => m.text === "ready"));
    const { directories, files } = await app.api("memory");
    const { pa, shadow } = directories;
    const initial = files.find(f => f.scope === "pa" && f.path === "core.md");
    await appendFile(join(pa, "SOUL.md"), "OWNER_TONE\n");
    await writeFile(join(pa, "memory/core.md"), "ORCHARD_CORE");
    await writeFile(join(shadow, "memory/core.md"), "SHADOW_CORE");
    await writeFile(join(shadow, "memory/notes/fruit.md"), "ORCHARD_INTERNAL");
    await writeFile(join(shadow, "memory/notes/observations.md"), "PRIVATE_OBSERVATION");
    await writeFile(join(shadow, "memory/daily/HANDOFF.md"), "HANDOFF_UNIQUE");
    await writeFile(join(shadow, "memory/daily/TODAY.md"), "TODAY_UNIQUE");
    await writeFile(join(pa, "memory/raw/fruit.md"), "RAW_PRIVATE");
    await app.api("memory", { scope: "pa", path: "core.md", baseRevision: initial.revision, content: "stale" }, 400);
    const updated = await app.api("memory", { scope: "pa", path: "notes/fruit.md", content: "ORCHARD_NOTE" });
    assert.equal(updated.files.find(f => f.scope === "pa" && f.path === "core.md").content, "ORCHARD_CORE");
    assert.equal(await readFile(join(pa, "memory/notes/fruit.md"), "utf8"), "ORCHARD_NOTE");
    await app.api("messages", { id: "ask", text: "find" }, 202);
    const state = await app.state(s => s.checks.some(c => c.status === "sent"));
    assert.ok(state.messages.some(m => m.text.includes("checked")));
    assert.equal(state.jobs.length, 0);
  } finally { await app.stop(); }
  const next = await launch(cwd, t.signal);
  try {
    await next.state(s => s.messages.some(m => m.text === "reloaded"));
    await next.api("messages", { id: "again", text: "continue" }, 202);
    await next.state(s => s.messages.some(m => m.text === "continued"));
  } finally { await next.stop(); }
  assert.doesNotMatch(JSON.stringify(storedTraces(cwd)), /ORCHARD|RAW_PRIVATE|SHADOW_CORE|OWNER_TONE|PRIVATE_OBSERVATION|HANDOFF_UNIQUE|TODAY_UNIQUE/);
  const db = new DatabaseSync(join(cwd, "state.sqlite"), { readOnly: true });
  try { assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('memory','memory_files')").all(), []); }
  finally { db.close(); }
});

test("a blocked Shadow destination leaves PA and its saved revisions untouched", async t => {
  const cwd = await mockClaude(t, script);
  const store = localMemory(join(cwd, "local.sqlite"));
  const files = store.files;
  const pa = store.roleDirectory("pa");
  const shadow = store.roleDirectory("shadow");
  await mkdir(join(shadow, "memory"));
  await symlink(pa, join(shadow, "memory/daily"));
  assert.throws(() => files.saveBatch(["pa", "shadow"].map(scope =>
    ({ scope, path: "daily/TODAY.md", content: "one", baseRevision: 0 }))));
  assert.deepEqual(files.list("pa"), []);
  await assert.rejects(readFile(join(pa, "TODAY.md")), { code: "ENOENT" });
});
