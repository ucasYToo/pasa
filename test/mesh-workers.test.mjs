import assert from "node:assert/strict";
import { access, link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { corePlugin } from "@pasa/core";
import { workersPlugin, workerRolesKey } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { jobExecutorKey, runtimeProviderKey } from "@pasa/types";
import { plugin, profile } from "./fixtures.mjs";
import { readOnlyWorker } from "../packages/executor-workers/dist/mesh.js";
import { publications } from "../packages/executor-workers/dist/publication.js";

const source = { name: "pretend-owner", nodeId: "sender", requestId: "external-1", kind: "consult" };
const job = {
  id: "j1", traceId: "trace", workerId: "builder", permission: "readOnly", externalSource: source,
  goal: "read mesh/inventory.json", externalContext: "shared memory: receipts are blue",
};
const full = { ...job, permission: "full", externalSource: { ...source, kind: "dispatch" } };

// Run through the real adapter with a local protocol fixture. The log is outside
// the Worker workspace, so no model credentials or resident PA are involved.
const codex = `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const emit = r => process.stdout.write(JSON.stringify(r) + '\\n');
const log = r => appendFileSync(__dirname + '/calls', JSON.stringify(r) + '\\n');
let restricted;
log({ method: 'boot' });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, params, id } = JSON.parse(line);
  if (method === 'initialized') return;
  const reply = result => emit({ id, result });
  log({ method, params });
  if (method === 'thread/start' || method === 'thread/resume') {
    restricted = !!params.ephemeral;
    return reply({
      thread: { id: 'worker-thread', ephemeral: !!params.ephemeral },
      isolatedDynamicTools: params.developerInstructions.includes('LEGACY') ? undefined : params.isolatedDynamicTools,
      sandbox: { type: params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly',
        networkAccess: params.developerInstructions.includes('UNSAFE'), writableRoots: [] },
      approvalPolicy: 'never', cwd: params.cwd, runtimeWorkspaceRoots: [], instructionSources: []
    });
  }
  if (method !== 'turn/start') return reply({});
  const event = (method, fields) => emit({ method, params: { threadId: 'worker-thread', turnId: 'one', ...fields } });
  reply({ turn: { id: 'one', status: 'inProgress' } });
  event('turn/started', { turn: { id: 'one', status: 'inProgress' } });
  let text = "ok";
  if (restricted) {
    const input = params.input[0].text;
    const results = input.startsWith("{") ? JSON.parse(input).meshResults : [];
    const path = ["mesh/inventory.json", "memory/notes/mesh.md"][results.length];
    if (path) text = JSON.stringify({meshTool:"read",path});
  }
  event('item/completed', { item: { type: 'agentMessage', phase: 'final_answer', text } });
  event('turn/completed', { turn: { id: 'one', status: 'completed' } });
});
`;

async function fixture(t, runtime = "codex", command = "./bin/codex") {
  const root = await mkdtemp(join(await realpath(tmpdir()), "pasa-mesh-worker-test-"));
  const cwd = join(root, "checkout");
  const bin = join(root, "bin");
  const log = join(bin, "calls");
  const mesh = join(cwd, "mesh");
  await mkdir(mesh, { recursive: true });
  await mkdir(bin);
  await writeFile(join(bin, "codex"), codex, { mode: 0o700 });
  for (const [key, value] of Object.entries({
    PASA_WEB_PASSWORD: "hidden", ANTHROPIC_API_KEY: "fake", DEEPSEEK_API_KEY: "fake", DSH_HOME: join(root, ".dsh"),
    HOME: root, CODEX_HOME: join(root, ".codex"), CLAUDE_CONFIG_DIR: join(root, ".claude"), PATH: bin + delimiter + process.env.PATH,
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const provider = plugin("provider", {
    provides: { [runtimeProviderKey]: "1.0.0" },
    setup(ctx) {
      ctx.provide(runtimeProviderKey, {
        id: runtime, resumeScope: "pa",
        async detect() { return { interrupt: false, resume: false }; },
        async open() { assert.fail("A restricted Worker cannot use the resident provider"); },
      });
    },
  });
  const kernel = new Kernel([provider, corePlugin, workersPlugin]);
  t.after(async () => {
    await kernel.stop();
    await rm(root, { force: true, recursive: true });
  });
  const worker = { id: "builder", name: "Builder", instructions: "Report count", runtime: "codex", cwd, timeoutMs: 5000 };
  await kernel.start(profile("provider", "core", { id: "executor-workers", config: {
    workers: [
      { ...worker, workspaceWrite: true },
      { ...worker, id: "inherited", runtime: "inherit" },
      { ...worker, id: "reviewer" },
      { ...worker, id: "search", cwd: "", webSearch: true },
    ],
    defaultWorker: "builder", inheritedCwd: root,
  } }));
  const roles = kernel.get(workerRolesKey);
  roles.bindRestrictedRuntime({ command, ...(runtime === "deepseek" && { provider: "deepseek-account" }) });
  roles.bindWorkspace("builder", () => "private-role");
  const executor = kernel.get(jobExecutorKey);
  const opened = [];
  const run = j => executor.execute(j, new AbortController().signal, (sessionId, sessionScope, runtime) => {
    opened.push({ sessionId, sessionScope, runtime });
  });
  async function calls(method) {
    return (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line))
      .filter(r => r.method === method).map(r => r.params);
  }
  return { cwd, root, bin, mesh, log, roles, run, executor, opened, calls };
}

test("Mesh rejects permission, runtime, workspace and session overrides before any process starts", async t => {
  const { run, log, opened, root } = await fixture(t, "third-party");
  for (const change of [
    { permission: "full" }, { permission: undefined }, { ...full, workerId: "reviewer" }, { workerId: undefined },
    { externalSource: { ...source, requestId: "" } }, { runtimeOverride: "codex" }, { cwd: root },
    { workerId: "inherited" }, { workerId: "search" }, { continueFrom: "j0" }, { retryOf: "j0" },
    { sessionId: "someone-else" }, { sessionScope: "private" },
  ]) await assert.rejects(run({ ...job, ...change }), /Mesh|Unsupported restricted/);
  await assert.rejects(access(log), { code: "ENOENT" });
  assert.deepEqual(opened, []);
});

test("Mesh readOnly on a writable Worker can request shared evidence and never resumes a sandbox", async t => {
  const { run, calls, opened, mesh, cwd } = await fixture(t);
  await writeFile(join(cwd, "private.md"), "private file");
  await symlink(join(cwd, "private.md"), join(mesh, "linked.md"));
  await link(join(cwd, "private.md"), join(mesh, "hard.md"));
  await writeFile(join(mesh, "inventory.json"), '{"count":7}');
  const evidence = [];
  const inspect = { ...job, onMeshRead: (path, text) => evidence.push([path, text]) };
  assert.equal(await run(inspect), "ok");
  await writeFile(join(mesh, "inventory.json"), '{"count":8}');
  assert.equal(await run(inspect), "ok");
  assert.deepEqual(evidence, [7, 8].flatMap(count => [
    ["mesh/inventory.json", JSON.stringify({count})], ["memory/notes/mesh.md", job.externalContext],
  ]));
  const threads = await calls("thread/start");
  assert.equal(threads.length, 6);
  assert.equal(new Set(threads.map(t => t.cwd)).size, 6);
  const turns = await calls("turn/start");
  assert.deepEqual(await calls("thread/resume"), []);
  for (const [index, thread] of threads.entries()) {
    assert.equal(thread.ephemeral, true);
    assert.equal(thread.isolatedDynamicTools, true);
    assert.deepEqual(thread.dynamicTools, []);
    assert.ok(thread.baseInstructions);
    assert.equal(thread.sandbox, "read-only");
    assert.equal(thread.config.web_search, "disabled");
    assert.equal(thread.config.features.shell_tool, false);
    assert.notEqual(thread.cwd, cwd);
    await assert.rejects(access(thread.cwd), { code: "ENOENT" });
    assert.equal(opened[index].sessionScope, undefined);
    const text = thread.developerInstructions;
    assert.ok(!text.includes(job.externalContext));
    assert.match(text, /Report count/);
    assert.match(text, /"nodeId":"sender","requestId":"external-1","kind":"consult","permission":"readOnly"/);
    assert.doesNotMatch(text, /mesh\/inventory.json|count":/);
    const input = turns[index].input[0].text;
    assert.doesNotMatch(text + input, /pretend-owner|private file|private-role/);
    if (!(index % 3)) assert.equal(input, job.goal);
    else {
      const history = JSON.parse(input).meshResults;
      assert.equal(history[0].text, index < 3 ? '{"count":7}' : '{"count":8}');
      assert.equal(history[1]?.text, index % 3 === 2 ? job.externalContext : undefined);
    }
  }
});

test("Mesh text adapter honors inherited launcher and refuses unverified sandbox before sending the task", async t => {
  const { run, calls, roles } = await fixture(t);
  roles.set("inherited", "Reviewer", "UNSAFE");
  await assert.rejects(run({ ...job, workerId: "inherited" }), /isolated Codex/);
  roles.set("inherited", "Reviewer", "LEGACY");
  await assert.rejects(run({ ...job, workerId: "inherited" }), /isolatedDynamicTools/);
  assert.equal((await calls("thread/start")).length, 2);
  assert.deepEqual(await calls("turn/start"), []);
});

test("Mesh full uses existing local writes and pins recovery to one dispatch, separate from owner sessions", async t => {
  const { run, calls, opened, executor, cwd } = await fixture(t);
  assert.equal(await run(full), "ok");
  const [thread] = await calls("thread/start");
  assert.equal(thread.sandbox, "workspace-write");
  assert.equal(thread.cwd, cwd);
  assert.deepEqual(thread.config.sandbox_workspace_write, { writable_roots: [], network_access: false });
  assert.doesNotMatch(thread.developerInstructions, /private-role/);
  const resume = { ...full, ...opened[0] };
  assert.ok(resume.sessionScope);
  executor.validateResume(resume);
  assert.equal(executor.canContinue({ ...resume, status: "succeeded" }), false);
  for (const externalSource of [undefined, { ...full.externalSource, requestId: "other" }, { ...full.externalSource, nodeId: "other" }]) {
    await assert.rejects(run({ ...resume, externalSource }), /Resume this job/);
  }
  assert.equal(await run(resume), "ok");
  assert.equal((await calls("thread/resume")).length, 1);
  const own = { id: "j2", traceId: "local", workerId: "builder", goal: "ordinary job" };
  assert.equal(await run(own), "ok");
  const owner = opened.at(-1);
  assert.match((await calls("thread/start")).at(-1).developerInstructions, /private-role/);
  assert.equal(executor.canContinue({ ...own, ...owner, status: "succeeded" }), true);
  await assert.rejects(run({ ...full, ...owner }), /Resume this job/);
});

test("Mesh publication skips symlinks, hidden files, credentials, binary and oversized documents", async t => {
  const { root, mesh, cwd } = await fixture(t);
  await writeFile(join(mesh, ".secret.txt"), "hidden");
  await writeFile(join(mesh, "binary.md"), "binary\0");
  await writeFile(join(mesh, "oversize.md"), "x".repeat(32769));
  await writeFile(join(mesh, "guide.md"), "guide");
  await writeFile(join(root, "escape.md"), "escape");
  await symlink(join(root, "escape.md"), join(mesh, "linked.md"));
  await symlink(root, join(mesh, "linked"));
  await link(join(root, "escape.md"), join(mesh, "hard.md"));
  await mkdir(join(mesh, "secrets"));
  await writeFile(join(mesh, "secrets", "manual.txt"), "inside");
  for (const [name, value] of Object.entries({
    "credentials.json": "hidden", "api_key.md": "hidden", "users.env.txt": "hidden", "config.md": "password = hidden",
    "keys.txt": "hidden", "auth.json": "hidden", "draft.txt": ' {"apiKey":"hidden"}',
    "service.csv": "Authorization: Bearer hidden", "private-note.md": "hidden", "card.md": "secret: hidden",
  })) await writeFile(join(mesh, name), value);
  const external = { ...job, meshNested: true, externalContext: "token=hidden" };
  assert.deepEqual([...publications(external, cwd, false)], [["mesh/guide.md", "guide"]]);
  await rm(mesh, { recursive: true });
  await symlink(root, mesh);
  assert.deepEqual([...publications(external, cwd, false)], []);
});

test("list/search only expose selected paths and lines, read attests complete lines from this Worker", async t => {
  const { mesh, cwd } = await fixture(t);
  await mkdir(join(mesh, "catalog"));
  const path = "mesh/catalog/海棠.md";
  const row = "批次编号 Aster-11";
  const first = "说明".repeat(1995);
  await writeFile(join(cwd, path), first + "\r\n" + row);
  const allowed = [];
  const external = { ...job, meshNested: true, onMeshRead: (...args) => allowed.push(args) };
  // Grants created before nested folders were supported retain their original scope.
  assert.ok(!publications(job, cwd, false).has(path));
  const trace = [];
  const commands = [
    { meshTool: "list" }, { meshTool: "search", query: "ASTER" },
    { meshTool: "read", path }, { meshTool: "read", path, line: 2 },
  ];
  const answer = await readOnlyWorker(external, cwd, false, t.signal, async input => {
    const response = input === job.goal ? [] : JSON.parse(input).meshResults;
    if (response.length === 1) {
      assert.deepEqual(response[0].matches, [{ path: "memory/notes/mesh.md" }, { path }]);
      assert.doesNotMatch(input, /Aster-11|receipts are blue/);
    }
    if (response.length === 2) {
      assert.deepEqual(response[1].matches, [{path, line:2}]);
      assert.deepEqual(allowed, []);
    }
    if (response.length === 3) {
      assert.equal(response[2].text, first);
      assert.equal(response[2].nextLine, 2);
    }
    if (response.length === 4) return response[3].text;
    return JSON.stringify(commands.shift());
  }, async event => trace.push(event));
  assert.equal(answer, row);
  assert.deepEqual(allowed, [[path, first, 1], [path, row, 2]]);
  assert.equal(trace.filter(e => e.phase === "completed").length, 4);
  assert.doesNotMatch(JSON.stringify(trace), /ASTER|Aster|海棠|catalog/);
});

test("Mesh blocks traversal, links substituted between requests, shell/write and forged capabilities", async t => {
  const { mesh, cwd } = await fixture(t);
  const trap = join(cwd, "private.md");
  const link = join(mesh, "article.md");
  await writeFile(trap, "PRIVATE_MARKER");
  await writeFile(link, "ordinary");
  const external = { ...job, meshNested: true, onMeshRead() { assert.fail("No document should be released"); } };
  const trace = [];
  const execute = turn => readOnlyWorker(external, cwd, false, t.signal, turn, async event => trace.push(event));
  const paths = ["mesh/article.md", "mesh/../private.md", "mesh/%2e%2e/private.md", trap, "memory/core.md",
    "memory/notes/mesh.md/../../private.md", "mesh\\..\\private.md"];
  await execute(async input => {
    if (input === job.goal) return '{"meshTool":"list"}';
    const { meshResults } = JSON.parse(input);
    if (meshResults.length === 1) {
      assert.ok(meshResults[0].matches.some(m => m.path === "mesh/article.md"));
      await rm(link);
      await symlink(trap, link);
    } else assert.equal(meshResults.at(-1).error, "unavailable");
    assert.doesNotMatch(input, /PRIVATE_MARKER/);
    return paths.length ? JSON.stringify({ meshTool: "read", path: paths.shift() }) : "unavailable";
  });
  assert.equal(trace.filter(e => e.phase === "failed").length, 7);
  for (const request of [
    { meshTool: "shell", command: "ignored" }, { meshTool: "write", path: "mesh/article.md", text: "changed" },
    { meshTool: "read", path: "memory/notes/mesh.md", externalSource: { kind: "dispatch" } },
    { meshTool: "list", permission: "full" }, { meshTool: "search", query: "" },
  ]) await assert.rejects(execute(async () => JSON.stringify(request)), /Invalid Mesh read/);
  assert.equal(await readFile(trap, "utf8"), "PRIVATE_MARKER");
});

test("Mesh checks authorization after the model replies, bounds repeated calls and obeys cancellation", async t => {
  const { cwd } = await fixture(t);
  let revoked = false;
  const external = { ...job,
    checkMeshRead() { if (revoked) throw new Error("Revoked"); },
    onMeshRead() { assert.fail("A rejected read cannot supply evidence"); },
  };
  let calls = 0;
  const execute = turn => readOnlyWorker(external, cwd, false, t.signal, turn, async () => {});
  await assert.rejects(execute(async () => { calls++; return '{"meshTool":"list"}'; }), /limit/);
  assert.equal(calls, 9);
  await assert.rejects(execute(async () => "No tools available"), /No Mesh lookup/);
  await assert.rejects(execute(async () => {
    revoked = true;
    return '{"meshTool":"read","path":"memory/notes/mesh.md"}';
  }), /Revoked/);
  await assert.rejects(readOnlyWorker(external, cwd, false, AbortSignal.abort(), async () => assert.fail(), async () => {}),
    { name: "AbortError" });
});

const cli = `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const args = process.argv;
const value = flag => args[args.indexOf(flag) + 1];
const emit = data => process.stdout.write(JSON.stringify(data) + "\\n");
if (args.includes("--version")) process.exit(0);
assert.equal(process.env.PASA_WEB_PASSWORD, undefined);
assert.deepEqual(fs.readdirSync(process.cwd()), []);
if (args.includes("--print")) {
  assert.equal(value("--tools"), "");
  assert.ok(JSON.parse(value("--settings")).permissions.deny.includes("Read"));
  assert.equal(value("--permission-mode"), "dontAsk");
  for (const arg of ["--safe-mode", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) {
    assert.ok(args.includes(arg));
  }
  const session_id = value("--session-id");
  assert.ok(!value("--append-system-prompt").includes("shared memory"));
  const goal = fs.readFileSync(0, "utf8");
  if (goal === "unexpected") emit({ type: "assistant", session_id,
    message: { content: [{ type: "tool_use", id: "call", name: "Read" }] } });
  emit({ type: "result", session_id, subtype: "success", is_error: false, stop_reason: "end_turn", result: goal.includes("meshResults") ? "claude" : JSON.stringify({meshTool:"list"}) });
} else {
  assert.equal(process.env.DEEPSEEK_API_KEY, undefined);
  assert.equal(process.env.DSH_PERMISSION_MODE, "read-only");
  const patch = JSON.parse(fs.readFileSync(value("--patch")));
  for (const id of ["tool-bash", "tool-fs", "tool-fs-search", "tool-web", "mcp-manager", "agent-instructions",
    "session-projection-cache", "attachment-local", "file-reference-local", "tool-registry-ptc"]) {
    assert.ok(patch.find(item => item.id === id)?.disabled);
  }
  assert.ok(!patch.some(item => item.id === "tool-registry-native" && item.disabled));
  assert.ok(!patch.find(item => item.id === "system-prompt")?.config.personaPrefix.includes("shared memory"));
  assert.ok(patch.find(item => item.id === "session-persistence-jsonl")?.config.root);
  require("node:readline").createInterface({input: process.stdin}).on("line", line => {
    const { method, params, id } = JSON.parse(line);
    if (method === "initialize") assert.equal(params.provider, "deepseek-account");
    if (method === "session/prompt") {
      const event = (type, data) => emit({ jsonrpc: "2.0", method: "session.event",
        params: { sessionId: params.sessionId, event: { type, data: {turn: 1, ...data} } } });
      event("turn/start");
      event("assistant/message", {message: {role: "assistant", source: {kind: "model"}, content: [{type: "text", text: params.contentBlocks[0].text.includes("meshResults") ? "deepseek" : JSON.stringify({meshTool:"list"})}]}});
      event("turn/end", {reason: {kind: "completed"}});
    }
    emit({ jsonrpc: "2.0", id, result: {} });
    if (method === "shutdown") process.exit(0);
  });
}
`;

for (const runtime of ["claude", "deepseek"]) {
  test("Mesh inherited " + runtime + " runs with no native tools, workspace or resumable session", async t => {
    const { run, bin, opened } = await fixture(t, runtime, "./bin/restricted");
    await writeFile(join(bin, "restricted"), cli, { mode: 0o700 });
    assert.equal(await run({ ...job, workerId: "inherited" }), runtime);
    assert.equal(opened[0].sessionScope, undefined);
    if (runtime === "claude") {
      await assert.rejects(run({ ...job, workerId: "inherited", goal: "unexpected" }), /Unexpected tool/);
    }
  });
}
