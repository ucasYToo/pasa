import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { assistantKey, assistantPlugin, corePlugin } from "@pasa/core";
import { workerRolesKey, workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { codexRuntimePlugin } from "@pasa/runtime-codex";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { jobExecutorKey, jobStoreKey, memoryStoreKey, traceStoreKey } from "@pasa/types";
import { snapshot } from "../packages/cli/dist/host.js";
import { clubCommand } from "../packages/channel-web/public/club-model.js";
import { paJobs, profile, scriptedPA } from "./fixtures.mjs";

const team = JSON.parse(await readFile(new URL("../examples/team.json", import.meta.url), "utf8"));
const roster = team.plugins.find(p => p.id === "executor-workers");
const web = roster.config.workers.find(w => w.id === "web");

test("only an explicitly isolated Codex Worker can advertise web.search", () => {
  assert.equal(roster.config.defaultWorker, "general");
  assert.deepEqual(roster.config.workers.filter(w => w.webSearch).map(w => w.id), ["web"]);
  assert.equal(web.runtime, "codex");
  assert.equal(web.cwd, "");
  workersPlugin.prepare(roster.config);
  for (const patch of [{ runtime: "inherit" }, { runtime: "claude" }, { runtime: "deepseek" },
    { runtime: "fake-echo" }, { cwd: "." }, { webSearch: "true" }, { capabilities: ["web.search"] }]) {
    assert.throws(() => workersPlugin.prepare({ workers: [{ ...web, ...patch }], defaultWorker: "web" }));
  }
  assert.throws(() => codexRuntimePlugin.prepare({ webSearch: true }));
});

// This executable sees an isolated process, validates its request before acknowledging,
// and returns only synthetic app-server events. No user credentials or network are used.
const server = String.raw`#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createInterface } = require("node:readline");
const source = path.dirname(process.argv[1]);
const record = data => fs.appendFileSync(path.join(source, "calls"), JSON.stringify(data) + "\n");
const send = data => console.log(JSON.stringify(data));
const auth = path.join(process.env.CODEX_HOME, "auth.json");
assert.equal(fs.readlinkSync(auth), path.join(source, "auth.json"));
assert.deepEqual(fs.readdirSync(process.env.CODEX_HOME), ["auth.json"]);
assert.deepEqual(fs.readdirSync(process.cwd()), []);
assert.equal(process.env.PRIVATE_ENV, undefined);
assert.equal(process.env.PASA_MANAGED, "1");
assert.equal(path.dirname(process.cwd()), process.env.HOME);
assert.ok(process.argv.includes("project_doc_max_bytes=0"));
record({ home: process.env.HOME });
(async () => {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    const reply = result => send({ id, result });
    const notify = (method, item) => send({ method, params: { threadId: "web", turnId: "t", item } });
    if (method === "initialize") {
      assert.equal(params.capabilities.experimentalApi, true);
      reply({});
    } else if (method === "initialized") continue;
    else if (method === "thread/start") {
      assert.equal(params.cwd, process.cwd());
      assert.equal(params.approvalPolicy, "never");
      assert.equal(params.sandbox, "read-only");
      assert.equal(params.useSearchMcp, false);
      assert.equal(params.ephemeral, true);
      assert.deepEqual(params.environments, []);
      assert.equal(params.config.web_search, "live");
      for (const key of ["shell_tool","unified_exec","memories","hooks","plugins","apps","multi_agent","view_image"]) {
        assert.equal(params.config.features[key], false);
        assert.equal(process.argv[process.argv.indexOf(key)-1], "--disable");
      }
      assert.match(params.developerInstructions, /原生 web_search/);
      assert.match(params.developerInstructions, /独立公开查询 Worker/);
      assert.doesNotMatch(JSON.stringify(params), /PRIVATE_/);
      reply({ thread: { id: "web", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false },
        approvalPolicy: "never", cwd: process.cwd(), runtimeWorkspaceRoots: [],
        instructionSources: fs.existsSync(path.join(source, "unsafe")) ? ["AGENTS.md"] : [] });
    } else if (method === "turn/start") {
      assert.deepEqual(params.environments, []);
      assert.doesNotMatch(JSON.stringify(params), /PRIVATE_/);
      const text = params.input[0].text;
      record({ text });
      if (text === "offline") process.exit(7);
      reply({ turn: { id: "t", status: "inProgress" } });
      send({ method: "turn/started", params: { threadId: "web", turn: { id: "t", status: "inProgress" } } });
      if (text === "forbidden") {
        notify("item/started", { type: "commandExecution", id: "forbidden" });
        continue;
      }
      if (text !== "guess") {
        const item = { type: "webSearch", id: "PRIVATE_QUERY", status: text === "failed" ? "failed" : "completed" };
        notify("item/started", item);
        notify("item/completed", item);
      }
      notify("item/completed", { type: "agentMessage", phase: "final_answer", text: "Public result https://example.org/" });
      send({ method: "turn/completed", params: { threadId: "web", turn: { id: "t", status: "completed" } } });
    } else if (method === "turn/interrupt" || method === "thread/unsubscribe") reply({});
    else assert.fail("Unexpected request " + method);
  }
})();
`;

async function fixture(t, decide = goal => paJobs([{ goal, key: "lookup", workerId: web.id }])) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-mock-search-"));
  const env = { PATH: process.env.PATH, CODEX_HOME: process.env.CODEX_HOME, PRIVATE_ENV: process.env.PRIVATE_ENV };
  const main = scriptedPA(echoRuntimePlugin, decide);
  const kernel = new Kernel([main, corePlugin, workersPlugin, assistantPlugin, sqliteStorePlugin]);
  t.after(async () => {
    await kernel.stop();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "codex"), server, { mode: 0o700 });
  await writeFile(join(dir, "auth.json"), "{}");
  await writeFile(join(dir, "AGENTS.md"), "PRIVATE_LOCAL");
  process.env.CODEX_HOME = dir;
  process.env.PRIVATE_ENV = "PRIVATE_ENV";
  process.env.PATH = [dir, dirname(process.execPath)].join(delimiter);
  const config = profile("runtime-fake-echo", "core", "assistant", roster,
    { id: "store-sqlite", config: { path: join(dir, "jobs.sqlite") } });
  const errors = [];
  async function start() {
    await kernel.start(config);
    kernel.get(assistantKey).start({ send() {}, onError: error => errors.push(error) });
  }
  await start();
  async function run(text) {
    const pa = kernel.get(assistantKey);
    const [job] = (await pa.chat(text)).jobs;
    await pa.idle();
    assert.deepEqual(errors, []);
    return kernel.get(jobStoreKey).get(job.id);
  }
  async function calls() {
    const entries = (await readFile(join(dir, "calls"), "utf8")).trim().split("\n").map(row => JSON.parse(row));
    const homes = entries.filter(e => e.home).map(e => e.home);
    assert.equal(new Set(homes).size, homes.length);
    for (const home of homes) await assert.rejects(access(home), { code: "ENOENT" });
    assert.equal(await readFile(join(dir, "auth.json"), "utf8"), "{}");
    return entries.filter(e => e.text).map(e => e.text);
  }
  return { kernel, run, calls, dir, start };
}

test("Club follows a prior public search across restart only after PA dispatch, in a new isolated thread", async t => {
  const { kernel, run, calls, start } = await fixture(t, text => {
    const goal = text.replace(/^\/job --worker web /, "");
    if (goal === "先等一下") return { type: "completed", finalAnswer: "好" };
    return paJobs([{ goal, workerId: web.id, key: "lookup" }]);
  });
  const first = await run("北京今天有雨吗");
  await kernel.stop();
  await start();
  const pa = kernel.get(assistantKey);
  const state = () => snapshot(kernel, []).jobs;
  const [previous] = state();
  assert.equal(previous.canContinue, false);
  assert.equal(previous.canFollowUp, true);
  assert.equal(previous.sessionId, null);
  const ask = text => clubCommand(web, previous, "", text);
  assert.deepEqual((await pa.chat(ask("先等一下"))).jobs, []);
  assert.ok((await pa.chat("/job --worker general --continue j1 不应转交")).dispatchError);
  assert.ok((await pa.chat("/job --worker web --runtime codex --continue j1 不应覆盖")).dispatchError);
  assert.equal(state().length, 1);
  const request = ask("明天呢").replace("j1 ", "j1 --key tomorrow ");
  const next = await run(request);
  assert.equal(next.continueFrom, first.id);
  assert.equal(next.goal, "明天呢");
  assert.equal(next.sessionId, null);
  assert.equal(next.status, "succeeded");
  assert.equal((await run(request)).id, next.id);
  assert.ok(state().at(-1).canFollowUp);
  await run(clubCommand(web, null, "", "重新查"));
  const inputs = await calls();
  assert.equal(inputs.length, 3);
  assert.equal(inputs[0], first.goal);
  assert.match(inputs[1], /仅作资料.*北京今天有雨吗.*Public result/);
  assert.match(inputs[1], /当前任务：明天呢$/);
  assert.equal(inputs[2], "重新查");
});

test("A reused member ID and arbitrary prior output cannot impersonate a verified web search", async t => {
  const { kernel } = await fixture(t);
  const store = kernel.get(jobStoreKey);
  const job = store.enqueue("本地任务", "private", "trace", "web");
  store.claim(job.id);
  store.finish(job.id, "succeeded", "PRIVATE_RESULT");
  assert.equal(snapshot(kernel, []).jobs[0].canFollowUp, undefined);
  const reply = await kernel.get(assistantKey).chat("/job --worker web --continue j1 查一查");
  assert.ok(reply.dispatchError);
  assert.equal(store.list().length, 1);
});

test("team search uses fresh temporary threads, exchanges public task data only and cleans up immediately", async t => {
  const { kernel, run, calls } = await fixture(t);
  const executor = kernel.get(jobExecutorKey);
  assert.deepEqual(executor.workers.filter(w => w.capabilities?.includes("web.search")).map(w => w.id), ["web"]);
  kernel.get(workerRolesKey).set("web", "天气查询", "核对日期和单位");
  assert.deepEqual(executor.workers.find(w => w.id === "web").capabilities, ["web.search"]);
  assert.throws(() => executor.validateResume({ workerId: "web", sessionId: "old", sessionScope: '["worker","web","codex",""]' }));
  const memory = kernel.get(memoryStoreKey);
  memory.set("my-note", "PRIVATE_MEMORY");
  memory.files.save({ scope: "worker:web", path: "MEMORY.md", content: "PRIVATE_WORKER" });
  const queries = ["public weather", "public domains", "核对 j1"];
  for (const query of queries) {
    const job = await run(query);
    assert.equal(job.status, "succeeded");
    assert.equal(job.output, "Public result https://example.org/");
    assert.equal(job.sessionId, null);
    const traces = kernel.get(traceStoreKey).list({ jobId: job.id });
    assert.deepEqual(traces.filter(e => e.operation === "tool").map(e => [e.phase, e.actor, e.toolName]),
      [["started", "worker", "webSearch"], ["completed", "worker", "webSearch"]]);
    assert.doesNotMatch(JSON.stringify(traces), /PRIVATE_|public weather|public domains|example.org/);
  }
  assert.deepEqual(await calls(), queries);
});

test("unconfirmed isolation, unexpected tools and missing or failed searches never yield a successful result", async t => {
  const { dir, run, calls } = await fixture(t);
  for (const text of ["forbidden", "guess", "failed", "offline"]) {
    const job = await run(text);
    assert.equal(job.status, "failed", job.output);
    assert.doesNotMatch(job.output, /example.org/);
  }
  assert.equal((await run("retry")).status, "succeeded");
  await writeFile(join(dir, "unsafe"), "");
  assert.equal((await run("must never be sent")).status, "failed");
  assert.deepEqual(await calls(), ["forbidden", "guess", "failed", "offline", "retry"]);
});
