import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { launch, mockClaude, storedTraces } from "./web-host.mjs";

// Record what actually crossed the runtime boundary, without copying prompts.
const script = String.raw`
import { appendFileSync } from "node:fs";
const actor = get("--tools") === "Read,Glob,Grep" ? "worker"
  : system.includes("name: pasa-inspect") ? "shadow" : "pa";
const data = input.startsWith("{") ? JSON.parse(input) : {};
const action = body => "好，我来安排。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(body) + "\n<<<END_PASA_ACTIONS>>>";
appendFileSync(new URL("calls.jsonl", import.meta.url), JSON.stringify({
  actor, cwd: process.cwd(), duty: system.includes("CHECK_ORCHARD"),
  soul: system.includes("ORCHARD_TONE"), task: input.includes("CHECK_SAMPLE"),
  core: input.split("ORCHARD_CORE").length - 1, systemCore: system.includes("ORCHARD_CORE"),
  private: /ORCHARD_(TONE|CORE)/.test(system + input)
}) + "\n");
let result = "ready";
if (actor === "worker") result = "样本已核对";
else if (actor === "shadow") result = data.workerResult
  ? JSON.stringify({ outcome: "done", text: "复核通过" })
  : data.request ? JSON.stringify({ note: "" }) : "[quiet]";
else if (data.workerResult) result = JSON.stringify({ outcome: "done", text: "审校完成。" });
else if (userText === "创建审校") result = action({ manage: {
  op: "worker", id: "proof", name: "审校", instructions: "核对样本。CHECK_ORCHARD"
} });
else if (userText.startsWith("请核对")) result = action({
  jobs: [{ key: "sample-" + userText.slice(-1), workerId: "proof", goal: "CHECK_SAMPLE" }]
});
`;

async function dispatch(app, n) {
  await app.api("messages", { id: "ask-" + n, text: "请核对样本" + n }, 202);
  const state = await app.state(s => s.jobs.some(j => j.id === "j" + n && j.deliveredAt));
  const job = state.jobs.find(j => j.id === "j" + n);
  assert.equal(job.workerId, "proof");
  assert.equal(job.goal, "CHECK_SAMPLE");
  assert.equal(job.output, "样本已核对");
  assert.equal(job.report.text, "审校完成。");
}

test("PA creates a Worker with private startup files that follow it across restart and project changes", {
  timeout: 25_000,
}, async t => {
  const cwd = await realpath(await mockClaude(t, script));
  const project = join(cwd, "checkout");
  await mkdir(project);
  await writeFile(join(project, "CLAUDE.md"), "project rules");
  const first = await launch(cwd, t.signal);
  let role, directory;
  try {
    await first.api("messages", { id: "create", text: "创建审校" }, 202);
    const state = await first.state(s => s.messages.some(m => m.replyTo === "create" && m.status !== "pending"));
    assert.equal(state.jobs.length, 0);
    role = (await first.api("memory")).directories["worker:proof"];
    assert.ok(role);
    const read = path => readFile(join(role, path), "utf8");
    for (const path of ["CLAUDE.md", "AGENTS.md", "SOUL.md"]) assert.ok((await read(path)).trim());
    for (const path of ["memory/notes", "memory/raw"]) assert.ok((await stat(join(role, path))).isDirectory());
    for (const root of [".claude", ".agents"]) {
      assert.match(await read(root + "/skills/pasa-memory/SKILL.md"), /^---\nname: pasa-memory\n/);
    }
    assert.equal(await read("memory/core.md"), "");
    await appendFile(join(role, "SOUL.md"), "ORCHARD_TONE\n");
    await writeFile(join(role, "memory/core.md"), "ORCHARD_CORE");
    await dispatch(first, 1);
    const { settings, workspaces } = await first.api("settings");
    directory = workspaces.activeWorkers.proof;
    assert.notEqual(directory, role);
    const guide = await readFile(join(directory, "PASA.md"), "utf8");
    assert.match(guide, /Pasa/i);
    assert.doesNotMatch(guide, /ORCHARD_(TONE|CORE)/);
    for (const entry of ["CLAUDE.md", "AGENTS.md"]) {
      const pointer = await readFile(join(directory, entry), "utf8");
      assert.match(pointer, /Pasa · Worker/);
      assert.doesNotMatch(pointer, /ORCHARD_(TONE|CORE)/);
      const link = pointer.match(/\]\(([^)]+)\)/)[1];
      assert.equal(join(directory, link), join(role, entry));
      assert.match(await read(entry), /续接[\s\S]+@SOUL\.md[\s\S]+@memory\/core\.md/);
    }
    settings.workers.find(w => w.id === "proof").cwd = project;
    await first.api("settings", settings);
  } finally { await first.stop(); }

  const next = await launch(cwd, t.signal);
  try {
    assert.equal((await next.api("memory")).directories["worker:proof"], role);
    assert.match(await readFile(join(role, "SOUL.md"), "utf8"), /ORCHARD_TONE/);
    assert.equal(await readFile(join(role, "memory/core.md"), "utf8"), "ORCHARD_CORE");
    await dispatch(next, 2);
    assert.equal(await readFile(join(project, "CLAUDE.md"), "utf8"), "project rules");
    for (const name of ["PASA.md", "AGENTS.md", "SOUL.md"]) {
      await assert.rejects(stat(join(project, name)), { code: "ENOENT" });
    }
  } finally { await next.stop(); }

  const calls = (await readFile(join(cwd, "calls.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  const workers = calls.filter(c => c.actor === "worker");
  assert.deepEqual(workers.map(c => c.cwd), [directory, project]);
  for (const turn of workers) {
    assert.ok(turn.duty && turn.soul && turn.task);
    assert.equal(turn.core, 1);
    assert.equal(turn.systemCore, false);
  }
  assert.ok(calls.some(c => c.actor === "pa"));
  assert.ok(calls.filter(c => c.actor !== "worker").every(c => !c.private));
  assert.doesNotMatch(JSON.stringify(storedTraces(cwd)), /ORCHARD_(TONE|CORE)/);
});
