import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { profile } from "./fixtures.mjs";

const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));

async function launch(t, cwd, env = process.env) {
  const child = spawn(process.execPath, [entry, "--web", "profile.json"], { cwd, env, signal: t.signal });
  let errors = "";
  child.stderr.on("data", (chunk) => { errors += chunk; });
  const done = once(child, "exit");
  async function stop() {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    const [code] = await done;
    assert.equal(code, 0, errors);
  }
  t.after(stop);
  const stdout = createInterface({ input: child.stdout });
  const { value: line } = await stdout[Symbol.asyncIterator]().next();
  assert.match(line, /Pasa · http:\/\/127\.0\.0\.1:\d+/, errors);
  const url = line.split(" ").at(-1);
  const request = (path, options) => fetch(url + path, options);
  const send = (id, text, origin = url) => request("/api/messages", {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ id, text }),
  });
  async function state(ready = () => true, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    do {
      const current = await (await request("/api/state")).json();
      if (ready(current)) return current;
      await delay(20);
    } while (Date.now() < deadline);
    throw new Error("Web state timed out: " + errors);
  }
  return { url, request, send, state, stop, done };
}

async function project(t, delayMs = 60) {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-web-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "profile.json"), JSON.stringify(profile("assistant", "core", "store-sqlite",
    "executor-local", { id: "runtime-fake-stream", config: { delayMs } },
    { id: "channel-web", config: { port: 0 } }, { id: "shadow-goals", config: { intervalMs: 0 } })));
  return cwd;
}

test("Web stop targets one instance, notifies tabs and preserves interrupted work across restarts", {
  timeout: 15000,
}, async t => {
  const cwd = await project(t, 30000);
  const env = { HOME: cwd, PATH: "/usr/bin:/bin" };
  const app = await launch(t, cwd, env);
  const port = Number(new URL(app.url).port);
  assert.notEqual(port, 4173);
  const service = await (await app.request("/api/service")).json();
  assert.equal(service.service, "pasa");
  assert.equal(service.stopping, false);
  assert.ok(service.instanceId);
  assert.deepEqual((await app.state()).service, service);
  const body = { instanceId: service.instanceId };
  const shutdown = (target, data, origin = target.url, path = "/api/stop") => target.request(path, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(data),
  });
  assert.equal((await post(app.request, "/api/stop", body)).status, 403);
  assert.equal((await shutdown(app, body, "https://other.invalid")).status, 403);
  assert.equal((await shutdown(app, body, app.url, "/api/stop?extra=1")).status, 403);
  assert.equal((await shutdown(app, {})).status, 400);
  assert.equal((await shutdown(app, { ...body, extra: true })).status, 400);
  assert.equal((await shutdown(app, { instanceId: "stale" })).status, 409);
  assert.deepEqual((await app.state()).service, service);

  await app.send("long-job", "/job test shutdown");
  const running = await app.state(s => s.jobs[0]?.status === "running");
  const stream = await app.request("/api/events", { signal: t.signal });
  const receipt = await shutdown(app, body);
  assert.equal(receipt.status, 202);
  assert.deepEqual(await receipt.json(), { stopping: true });
  const events = (await stream.text()).split("\n\n");
  assert.equal(events[0], "data: connected");
  assert.deepEqual(events.filter(e => e.startsWith("event: stopping")), ["event: stopping\ndata: " + service.instanceId]);
  assert.deepEqual(await app.done, [0, null]);
  const probe = connect(port, "127.0.0.1");
  t.after(() => probe.destroy());
  await assert.rejects(once(probe, "connect"), { code: "ECONNREFUSED" });

  const next = await launch(t, cwd, env);
  assert.notEqual(new URL(next.url).port, "4173");
  const restored = await next.state();
  assert.notEqual(restored.service.instanceId, service.instanceId);
  assert.equal((await shutdown(next, body)).status, 409);
  assert.deepEqual(restored.jobs.map(j => [j.id, j.status]), [[running.jobs[0].id, "interrupted"]]);
  const traces = await (await next.request("/api/traces")).json();
  assert.ok(traces.some(e => e.jobId === running.jobs[0].id && e.operation === "job.execute" && e.phase === "interrupted"));
  await next.stop();
});

test("Web delivers once, streams updates and replays history after restart", { timeout: 15000 }, async (t) => {
  const cwd = await project(t);
  const { send, request, state, stop } = await launch(t, cwd);
  const html = await (await request("/")).text();
  assert.match(html, /运行轨迹/);
  assert.match(html, /关注与研究/);
  assert.deepEqual([...html.matchAll(/<section data-page="(\w+)"[^>]*>/g)]
    .filter(m => !m[0].includes("hidden")).map(m => m[1]), ["overview"]);
  const nav = html.match(/<nav class="topnav"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.match(nav, /id="mesh-count"/);
  assert.deepEqual([...nav.matchAll(/<a href="#(\w+)"[^>]*>/g)].map(m => m[1]),
    ["overview", "workers", "tasks", "mesh", "settings"]);
  assert.match(html, /rel="icon" href="\/favicon\.svg"/);
  assert.match(html, /rel="icon" href="\/favicon\.ico"/);
  const svg = await request("/favicon.svg");
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  const favicon = await svg.text();
  const brand = html.match(/<symbol id="i-brand".*?<\/symbol>/)?.[0];
  assert.ok(brand && favicon.includes(brand));
  assert.match(favicon, /<use href="#i-brand"/);
  const ico = await request("/favicon.ico");
  assert.equal(ico.headers.get("content-type"), "image/x-icon");
  assert.deepEqual([...new Uint8Array(await ico.arrayBuffer()).slice(0, 4)], [0, 0, 1, 0]);
  for (const name of ["crew", "crew-plus", "crew-extra", "observatory", "observatory-mobile"]) {
    const image = await request("/" + name + ".png");
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await image.arrayBuffer()).toString("ascii", 1, 4), "PNG");
  }
  const assets = [...html.matchAll(/(?:href|src)="\/([\w-]+\.(?:css|js))"/g)].map(m => m[1]);
  for (const asset of assets) {
    const response = await request("/" + asset);
    assert.equal(response.status, 200, asset);
    const js = asset.endsWith(".js");
    assert.match(response.headers.get("content-type"), js ? /javascript/ : /css/);
    const source = await response.text();
    if (js) for (const [, imported] of source.matchAll(/from "\.\/([\w-]+\.js)"/g)) {
      if (!assets.includes(imported)) assets.push(imported);
    }
  }
  for (const file of ["pack.js", "mesh-graph.js", "pack.css", "memory.js", "club.js", "club-model.js", "club-trace.js", "club-debug.js", "shadow-chat.js", "shadow-chat.css", "club-views.js", "club-views.css", "club.css", "club-trace.css"]) {
    assert.ok(assets.includes(file), file);
  }
  assert.equal((await request("/profile.json")).status, 404);
  assert.equal((await send("bad", "/job foreign", "http://other.invalid")).status, 403);
  const stream = await request("/api/events");
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /connected/);
  assert.equal((await send("one", "/job secret-work")).status, 202);
  assert.match(new TextDecoder().decode((await reader.read()).value), /update/);
  await reader.cancel();
  await send("one", "/job secret-work");
  await send("two", "hello");
  const data = await state(s => s.messages.length >= 5 && s.messages.every(m => m.status !== "pending")
    && s.jobs[0]?.deliveredAt && s.shadowInbox.active === 0);
  assert.equal(data.jobs.length, 1);
  assert.equal(data.jobs[0].output, "stream: SECRET-WORK");
  assert.equal(data.jobs[0].report.outcome, "unknown");
  const updates = data.messages.filter(m => m.replyTo === "one");
  assert.deepEqual(updates.map(m => m.kind), ["dispatch", "report"]);
  for (const row of updates) {
    assert.equal(row.role, "pa");
    assert.equal(row.traceId, data.jobs[0].traceId);
    assert.deepEqual(row.jobIds, ["j1"]);
    assert.doesNotMatch(row.text, /secret-work|queued|succeeded/i);
  }
  assert.equal(updates[1].text, data.jobs[0].report.text);
  assert.match(updates[1].text, /没能核对出结论/);
  assert.ok(data.messages.every(m => m.role !== "worker"));
  assert.ok(data.messages.some(m => m.replyTo === "two" && m.text.includes("HELLO")));
  assert.ok(data.messages.every(m => m.channel === "web" && m.peer === "本机"));
  const user = data.messages.find(m => m.id === "two");
  const pa = data.messages.find(m => m.replyTo === user.id);
  assert.equal(user.status, "received");
  assert.equal(pa.status, "sent");
  assert.ok(pa.durationMs >= 40);
  assert.equal(pa.traceId, user.traceId);
  const traces = await (await request("/api/traces")).json();
  assert.doesNotMatch(JSON.stringify(traces), /secret-work|hello/i);
  assert.equal(traces.find(e => e.jobId === "j1").traceId, data.jobs[0].traceId);
  const after = traces[2].sequence;
  assert.deepEqual(await (await request("/api/traces?after=" + after)).json(), traces.slice(3));
  await stop();

  const next = await launch(t, cwd);
  const restored = await next.state();
  assert.equal(restored.jobs[0].status, "succeeded");
  assert.deepEqual(restored.jobs[0].report, data.jobs[0].report);
  assert.equal(restored.messages.length, 0);
  assert.deepEqual(await (await next.request("/api/traces")).json(), traces);
  await next.send("one", "/job secret-work");
  await next.send("three", "/remember color teal");
  const replay = await next.state(s => s.memory.length === 1);
  assert.equal(replay.jobs.length, 1);
  assert.ok(replay.messages.every(m => !m.text.includes("secret-work")));
  assert.equal(replay.session.queued, 0);
  await next.stop();
});

function post(request, path, data) {
  return request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
    signal: AbortSignal.timeout(2000),
  });
}

test("Web immediately shows queued messages, counts each once and keeps controls out of the queue", {
  timeout: 12000,
}, async t => {
  const cwd = await project(t, 5000);
  const { send, request, state, stop } = await launch(t, cwd);
  const session = action => post(request, "/api/session", { action });
  await send("first", "blocking turn");
  await state(s => s.session.canInterrupt);
  const privateText = "private-web-queue-marker";
  await send("second", privateText);
  await send("second", "duplicate");
  await send("third", "/memory");
  const before = await state();
  const users = s => s.messages.filter(m => m.role === "user");
  assert.deepEqual(users(before).map(m => [m.id, m.status]), [
    ["first", "received"], ["second", "pending"], ["third", "pending"],
  ]);
  const pending = users(before)[1];
  assert.equal(pending.text, privateText);
  assert.equal(before.session.queued, 2);
  assert.equal(before.shadowInbox.byRole.user, 3);
  for (const response of [await session("new"), await reload(request)]) {
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /排队/);
  }
  assert.equal((await session("interrupt")).status, 200);
  const middle = await state(s => s.session.canInterrupt && s.messages.some(m => m.replyTo === "second"));
  assert.equal(middle.session.queued, 1);
  const received = users(middle)[1];
  assert.equal(received.status, "received");
  assert.equal(received.at, pending.at);
  assert.ok(received.traceId);
  assert.equal((await session("interrupt")).status, 200);
  const done = await state(s => s.messages.some(m => m.replyTo === "third"));
  assert.equal(done.session.queued, 0);
  assert.equal(done.shadowInbox.byRole.user, 3);
  assert.deepEqual(users(done).map(m => m.id), ["first", "second", "third"]);
  assert.equal(done.messages.length, 6);
  assert.equal((await session("new")).status, 200);
  await stop();
  assert.equal((await readFile(join(cwd, ".pasa", "pasa.sqlite"))).includes(privateText), false);
});

test("Web interrupts an active PA turn immediately, then opens a new conversation", { timeout: 12000 }, async t => {
  const cwd = await project(t, 5000);
  const { send, request, state, stop } = await launch(t, cwd);
  const session = (action) => post(request, "/api/session", { action });
  assert.equal((await session("unknown")).status, 400);
  assert.equal((await session("interrupt")).status, 409);
  await send("long", "a long turn");
  const active = await state(s => s.messages.some(m => m.role === "pa" && m.status === "pending"));
  const draft = active.messages.find(m => m.replyTo === "long");
  assert.equal(draft.role, "pa");
  assert.equal((await session("new")).status, 409);
  assert.equal((await session("interrupt")).status, 200);
  const done = await state(s => s.messages.some(m => m.id === draft.id && m.status === "failed"));
  const interrupted = done.messages.find(m => m.id === draft.id);
  assert.match(interrupted.text, /中断/);
  assert.ok(interrupted.durationMs < 5000);
  assert.equal(done.messages.length, 2);
  assert.equal((await session("new")).status, 200);
  await stop();
});

test("Web state caps its live conversation at the latest 300 rows", { timeout: 15000 }, async t => {
  const cwd = await project(t);
  const { send, state, stop } = await launch(t, cwd);
  for (let i = 0; i < 152; ++i) await send("line-" + i, "/memory");
  const data = await state(s => s.messages.some(m => m.replyTo === "line-151" && m.status === "sent"));
  assert.equal(data.messages.length, 300);
  assert.equal(data.messages[0].id, "line-2");
  assert.equal(data.messages.at(-1).replyTo, "line-151");
  await stop();
});

test("Web exposes scoped memory files, version conflicts and restoration independently of messages", {
  timeout: 12000,
}, async t => {
  const cwd = await project(t);
  const { request, state, stop } = await launch(t, cwd);
  const memory = () => request("/api/memory").then(r => r.json());
  const initial = await memory();
  assert.equal((await post(request, "/api/memory/review", { prompt: "override" })).status, 400);
  assert.equal((await post(request, "/api/memory/review", {})).status, 409, "simulated hosts cannot run real memory reviews");
  assert.ok(initial.scopes.includes("pa") && initial.scopes.includes("shadow"));
  assert.ok(initial.maxLength > 0);
  const location = { scope: "pa", path: "notes/test.md" };
  const change = (fields) => post(request, "/api/memory", { ...location, ...fields });
  const first = await (await change({ content: "VERSION_ONE", baseRevision: 0 })).json();
  assert.equal(first.files.find(f => f.path === location.path).revision, 1);
  assert.equal((await change({ content: "STALE", baseRevision: 0 })).status, 400);
  assert.equal((await change({ content: "VERSION_TWO", baseRevision: 1 })).status, 200);
  assert.equal((await change({ restoreRevision: 1, baseRevision: 2 })).status, 200);
  const restored = (await memory()).files.find(f => f.path === location.path);
  assert.equal(restored.revision, 3);
  assert.equal(restored.content, "VERSION_ONE");
  assert.equal(restored.history[0].content, "VERSION_TWO");
  assert.equal((await state()).messages.length, 0);
  await stop();
});

test("Web goals record ordinary changes silently, notify a meaningful change and support revocation",
  { timeout: 12000 }, async t => {
    const cwd = await project(t);
    const release = (line) => writeFile(join(cwd, "release.md"), line);
    await release("initial");
    const { send, request, state, stop } = await launch(t, cwd);
    await send("a", "/watch release.md stable");
    await state((s) => s.goals.length === 1);
    await release("minor edit");
    await send("b", "/check");
    const normal = await state(s => s.findings.length === 1);
    assert.equal(normal.findings[0].delivery, "silent");
    assert.equal(normal.messages.length, 4);
    await release("stable 2.0");
    await send("c", "/check");
    const urgent = await state(s => s.findings[0]?.delivery === "sent");
    assert.equal(urgent.messages.length, 7);
    assert.equal(urgent.messages.filter(m => m.text.includes("g1/f2")).length, 1);
    assert.doesNotMatch(JSON.stringify(urgent.findings), /stable 2.0/);
    const events = await (await request("/api/traces")).json();
    assert.equal(events.filter(e => e.operation === "shadow.research").length, 2);
    await send("d", "/pause g1");
    await state(s => s.goals[0]?.enabled === false);
    await send("e", "/unwatch g1");
    const removed = await state(s => !s.goals.length);
    assert.deepEqual(removed.findings, []);
    await stop();
  });

async function save(request, settings) {
  return request("/api/settings", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(settings),
  });
}

async function reload(request) {
  return request("/api/apply", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
}

test("admin saves a roster, reloads the same port and persists Worker selection and Shadow behavior", {
  timeout: 16000,
}, async t => {
  const cwd = await project(t);
  const { send, request, state, stop } = await launch(t, cwd);
  const { settings, generalAssistantId } = await (await request("/api/settings")).json();
  assert.equal(generalAssistantId, "default");
  assert.equal(settings.im.channel, "none");
  const writer = { id: "writer", name: "编辑", runtime: "fake-echo", cwd: "", instructions: "精简", timeoutMs: 5000 };
  settings.workers.push(writer);
  assert.equal((await save(request, { ...settings, defaultWorker: "unknown" })).status, 400);
  settings.defaultWorker = "writer";
  const removal = await save(request, { ...settings, workers: [writer] });
  assert.equal(removal.status, 400);
  assert.match((await removal.json()).error, /通用助手/);
  settings.shadow.reactive = false;
  settings.shadow.dailyBudget = 3;
  settings.shadow.cooldownMs = 2500;
  const pending = await (await save(request, settings)).json();
  assert.ok(pending.pending);
  assert.equal(pending.active.workers.length, 1);
  assert.equal((await reload(request)).status, 202);
  for (let i = 0; i < 80; i++) {
    await delay(50);
    const current = await request("/api/settings").then(r => r.json()).catch(() => null);
    if (current && !current.pending) break;
  }
  const { active } = await (await request("/api/settings")).json();
  assert.deepEqual(active, settings);
  await send("one", "/job copy");
  await send("two", "/job --worker default hello");
  await send("three", "/job --worker absent skip");
  const done = await state(s => s.jobs.length === 2 && s.jobs.every(j => j.deliveredAt));
  assert.deepEqual(done.jobs.map(j => j.workerId), ["writer", "default"]);
  assert.match(done.jobs[0].output, /echo: copy/);
  assert.match(done.jobs[1].output, /stream: HELLO/);
  assert.deepEqual(done.jobs.map(j => j.report.outcome), ["unknown", "unknown"]);
  assert.ok(done.jobs.every(j => !j.review));
  assert.ok(done.messages.some(m => m.text.includes("找不到 Worker")));
  await send("plain", "hello without observer");
  const chatted = await state(s => s.messages.some(m => m.replyTo === "plain" && m.status === "sent"));
  assert.equal(chatted.shadowInbox.active, 0);
  const traces = await (await request("/api/traces")).json();
  assert.equal(traces.find(t => t.jobId === "j1" && t.operation === "runtime.turn").runtime, "fake-echo");
  assert.ok(traces.every(t => t.operation !== "shadow.review" && t.operation !== "shadow.observe"));
  assert.equal(traces.filter(t => t.operation === "job.report" && t.phase === "started").length, 2);
  await writeFile(join(cwd, "news"), "notes");
  await send("four", "/watch news release");
  const watched = await state(s => s.goals.length);
  assert.equal(watched.goals[0].remainingToday, 3);
  await stop();
  const next = await launch(t, cwd);
  assert.deepEqual((await (await next.request("/api/settings")).json()).active, settings);
  assert.equal((await next.state()).jobs[0].workerId, "writer");
  await next.stop();
});

test("a saved IM draft with a missing credential never starts an external connection", { timeout: 12000 }, async t => {
  const cwd = await project(t);
  const { request, stop } = await launch(t, cwd);
  const { settings } = await (await request("/api/settings")).json();
  Object.assign(settings.im, { channel: "telegram", accountId: "123", ownerId: "456", tokenEnv: "PASA_TOKEN_NOT_CONFIGURED_TEST" });
  const response = await (await save(request, settings)).json();
  assert.deepEqual(response.missingEnv, [settings.im.tokenEnv]);
  assert.equal((await reload(request)).status, 409);
  await stop();
  const next = await launch(t, cwd);
  const restored = await (await next.request("/api/settings")).json();
  assert.equal(restored.active.im.channel, "none");
  assert.equal(restored.settings.im.channel, "telegram");
  assert.ok(restored.pending);
  await next.stop();
});

test("Club on Web routes through PA, deduplicates a retry and resumes the chosen runtime after restart",
  { timeout: 20000 }, async t => {
    const { clubCommand, clubMembers } = await import("../packages/channel-web/public/club-model.js");
    const cwd = await project(t, 10);
    const fixture = new URL("./fixtures/m2-runtime.mjs", import.meta.url).href;
    await writeFile(join(cwd, "claude"), "#!/usr/bin/env node\nimport(" + JSON.stringify(fixture) + ");", { mode: 0o700 });
    const env = { ...process.env, PATH: cwd + ":" + process.env.PATH };
    const first = await launch(t, cwd, env);
    const settings = (await (await first.request("/api/settings")).json()).active;
    const member = settings.workers[0];
    const command = clubCommand(member, null, "claude", "tool");
    assert.ok((await first.send("club-original", command)).ok);
    assert.ok((await first.send("club-original", command)).ok);
    const state = await first.state(s => s.jobs[0]?.deliveredAt, 7500);
    assert.equal(state.workerConcurrency, 3);
    assert.equal(state.jobs.length, 1);
    const [job] = state.jobs;
    assert.equal(job.status, "succeeded");
    assert.equal(job.canContinue, true);
    assert.equal(job.runtimeOverride, "claude");
    assert.equal(job.workerId, member.id);
    assert.equal(job.sessionScope, undefined);
    const [turn] = clubMembers(settings, state, new Set())[0].sessions[0].turns;
    assert.equal(turn.request.id, "club-original");
    assert.equal(turn.reply.role, "pa");
    assert.equal(turn.reply.kind, "dispatch");
    assert.ok(state.messages.every(m => m.role !== "worker"));
    assert.ok(state.messages.some(m => m.kind === "report" && m.role === "pa" && m.traceId === job.traceId));
    const events = await (await first.request("/api/traces")).json();
    assert.ok(events.some(e => e.actor === "worker" && e.jobId === job.id && e.toolName === "Read"));
    await first.stop();

    const next = await launch(t, cwd, env);
    const restored = await next.state();
    assert.equal(restored.jobs[0].canContinue, true);
    assert.ok((await next.send("club-more", clubCommand(member, restored.jobs[0], "", "next"))).ok);
    const after = await next.state(s => s.jobs.find(j => j.continueFrom === job.id)?.deliveredAt, 7500);
    const active = (await (await next.request("/api/settings")).json()).active;
    assert.deepEqual(active.workers, settings.workers);
    const [entry] = clubMembers(active, after, new Set());
    assert.equal(entry.sessions.length, 1);
    const chain = entry.sessions[0].jobs;
    assert.equal(chain.length, 2);
    assert.equal(chain[1].sessionId, job.sessionId);
    assert.equal(chain[1].output, "continued");
    assert.equal(chain[1].runtimeOverride, "claude");
  });

test("one runtime switch observes every project and retains older folder grants until expanded", {
  timeout: 20000, skip: process.platform === "win32",
}, async t => {
  const cwd = await project(t);
  const env = { HOME: cwd, PATH: "/bin:/usr/bin" };
  const workspace = await mkdtemp(join(cwd, "project-"));
  const inside = await mkdtemp(join(workspace, "child-"));
  const sibling = await mkdtemp(workspace + "-other");
  let app = await launch(t, cwd, env);
  const configure = async (runtime, enabled, root) => {
    const response = await app.request("/api/observation", {
      method: "POST", headers: { origin: app.url, "content-type": "application/json" },
      body: JSON.stringify({ runtime, enabled, workspace: root }),
    });
    assert.equal(response.status, 200, await response.text());
  };
  assert.deepEqual((await app.state()).observation.map(o => [o.runtime, o.enabled]),
    [["claude", false], ["codex", false], ["deepseek", false]]);
  assert.equal((await post(app.request, "/api/observation", { runtime: "claude", enabled: true })).status, 403);
  await configure("claude", true, workspace); // Legacy registration from an older client.
  await configure("codex", true);
  await configure("codex", true);
  const hooks = JSON.parse(await readFile(join(cwd, ".codex/hooks.json"), "utf8")).hooks;
  const claude = JSON.parse(await readFile(join(cwd, ".claude/settings.json"), "utf8")).hooks;
  async function capture(name, extra = {}, files = hooks, flags = {}) {
    assert.equal(files[name].length, 1);
    const child = spawn("/bin/sh", ["-c", files[name][0].hooks[0].command], {
      cwd, env: { ...env, TMPDIR: sibling, ...flags }, signal: t.signal,
    });
    const done = once(child, "close");
    child.stdin.end(JSON.stringify({ cwd: inside, session_id: "shared-id", hook_event_name: name,
      tool_input: "private-args", tool_response: "private-result", ...extra }));
    assert.equal((await done)[0], 0);
  }
  const steps = async (runtime, id = "shared-id") => (await app.request("/api/local?runtime=" + runtime + "&sessionId=" + id)).json();
  await capture("SessionStart", {}, hooks, { PASA_MANAGED: "1" });
  await capture("SessionStart", { cwd: sibling }, claude);
  await capture("SessionStart", { agent_id: "child" });
  assert.deepEqual((await app.state()).activities, []);
  await capture("SessionStart", {}, claude);
  await capture("SessionStart");
  await capture("SessionStart");
  const prompt = "虚构的测试消息 🛠️ ".repeat(500);
  await capture("UserPromptSubmit", { turn_id: "t1", prompt: prompt + " token=hidden-key" });
  await capture("PreToolUse", { tool_name: "Read", tool_use_id: "one" });
  await capture("PreToolUse", { tool_name: "Read", tool_use_id: "one" });
  await capture("PostToolUse", { tool_name: "Read", tool_use_id: "one" });
  await capture("PostModelRequest", { token_usage: { input_tokens: 24, output_tokens: 4, cached_input_tokens: 3 } });
  await capture("Stop", { turn_id: "t1", last_assistant_message: "核对完成" });
  await capture("Stop", { turn_id: "t1", last_assistant_message: "duplicate" });
  const list = await steps("codex");
  assert.deepEqual(list.map(e => e.kind), ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostModelRequest", "Stop"]);
  assert.equal(list[0].traceId, list.at(-1).traceId);
  assert.ok(list[1].text.startsWith(prompt));
  assert.equal(list.at(-1).text, "核对完成");
  assert.doesNotMatch(JSON.stringify(list), /hidden-key|private-args|private-result|duplicate/);
  assert.equal((await steps("claude")).length, 1);
  const snapshot = await app.state();
  assert.equal(snapshot.activities.length, 2);
  assert.equal(snapshot.activities.find(a => a.runtime === "codex").status, "waiting-input");
  assert.equal(snapshot.jobs.length, 0);
  const traces = await (await app.request("/api/traces")).json();
  assert.equal(traces.filter(row => row.toolName === "Read").length, 2);
  assert.equal(traces.find(row => row.operation === "model" && row.actor === "external").usage.cachedInputTokens, 3);
  assert.doesNotMatch(JSON.stringify({ traces, snapshot }), /虚构的测试消息|核对完成|hidden-key/);
  const other = { cwd: sibling, session_id: "other-repo" };
  await capture("UserPromptSubmit", { ...other, prompt: "another project" });
  assert.equal((await steps("codex", other.session_id))[0].text, "another project");
  assert.equal((await steps("codex")).length, 6);
  await app.stop();
  app = await launch(t, cwd, env);
  const restored = await app.state();
  assert.ok(restored.activities.every(a => a.status === "unknown"));
  assert.deepEqual(new Set(restored.activities.filter(a => a.runtime === "codex").map(a => a.workspace)),
    new Set([await realpath(inside), await realpath(sibling)]));
  assert.equal(restored.observation.find(o => o.runtime === "codex").workspace, undefined);
  assert.equal(restored.observation.find(o => o.runtime === "claude").workspace, await realpath(workspace));
  await capture("Stop", { ...other, last_assistant_message: "project done" });
  assert.equal((await steps("codex", other.session_id)).at(-1).text, "project done");
  await capture("SessionEnd", { ...other, cwd: join(await realpath(sibling), "removed-worktree") });
  assert.equal((await steps("codex", other.session_id)).at(-1).kind, "SessionEnd");
  await capture("SessionEnd");
  assert.equal((await steps("codex")).length, 7);
  await configure("codex", false);
  await capture("SessionStart");
  assert.deepEqual(await steps("codex"), []);
  assert.deepEqual(await steps("codex", other.session_id), []);
  assert.equal((await app.state()).activities.length, 1);
  await configure("codex", true, sibling);
  assert.deepEqual(await steps("codex"), []);
  assert.equal((await steps("codex", other.session_id)).length, 3);
  await capture("SessionStart", other, claude);
  assert.deepEqual(await steps("claude", other.session_id), []);
  await configure("claude", true);
  assert.deepEqual(JSON.parse(await readFile(join(cwd, ".claude/settings.json"), "utf8")).hooks, claude);
  await capture("SessionStart", other, claude);
  assert.equal((await steps("claude", other.session_id)).length, 1);
  assert.equal((await steps("claude")).length, 1);
  assert.equal((await app.state()).observation.find(o => o.runtime === "claude").workspace, undefined);
  await configure("claude", false);
  await configure("codex", false);
  assert.deepEqual((await app.state()).activities, []);
});
