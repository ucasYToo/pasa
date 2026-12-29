import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

// Run both from source tests and through the globally installed candidate bin.
// No repository imports, real credentials, default ports or external providers.
export async function checkWebhooks(command, args = []) {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-webhook-check-"));
  const password = randomUUID();
  const env = { HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH, PASA_WEB_PASSWORD: password };
  const config = { schemaVersion: 1, plugins: [
    { id: "assistant" }, { id: "core" }, { id: "runtime-fake-echo", config: { demo: true } },
    { id: "executor-local" }, { id: "store-sqlite", config: { path: "events.sqlite" } },
  ] };
  const api = "/api/webhooks";
  let url, cookie, child, exited;
  function call(path, options = {}) {
    return fetch(url + path, { signal: AbortSignal.timeout(5000), redirect: "error", ...options });
  }
  async function start() {
    child = spawn(command, [...args, "--web", "hooks.json", "--port", "0"], {
      cwd, env, stdio: ["ignore", "pipe", "inherit"], timeout: 30_000, killSignal: "SIGKILL",
    });
    exited = once(child, "exit");
    const lines = createInterface({ input: child.stdout });
    const [line] = await Promise.race([once(lines, "line"), exited.then(() => { throw new Error("Webhook host exited"); })]);
    url = /^Pasa · (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)?.[1];
    assert.ok(url);
    assert.equal((await call(api)).status, 401);
    const login = await call("/api/login", { method: "POST", headers: { origin: url, "content-type": "application/json" },
      body: JSON.stringify({ password }) });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie").split(";")[0];
  }
  async function admin(path, input) {
    const response = await call(path, { headers: { cookie, origin: url, "content-type": "application/json" },
      ...(input && { method: "POST", body: JSON.stringify(input) }) });
    assert.equal(response.status, 200, path);
    return response.json();
  }
  async function wait(id) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const row = (await admin(api)).events.find(e => e.id === id);
      if (row?.status === "completed") return row;
      assert.notEqual(row?.status, "failed");
      await delay(25);
    }
    assert.fail("Timed out waiting for Webhook PA decision");
  }
  async function post(hook, headers, body, status) {
    const response = await call("/webhooks/" + hook.id, { method: "POST", body,
      headers: { "content-type": "application/json", ...headers } });
    assert.equal(response.status, status);
    return response.json();
  }
  try {
    await writeFile(join(cwd, "hooks.json"), JSON.stringify(config));
    await start();
    const settings = await admin(api);
    assert.ok(settings.workers.length);
    const workerId = settings.workers[0].id;
    const hook = await admin(api, { action: "save", hook: { name: "Inventory", prompt: "Count items: tea, coffee", workerId } });
    const authorization = "Bearer " + hook.secret;
    await post(hook, {}, undefined, 401);
    await post(hook, { authorization }, '{"prompt": "override"}', 400);
    const github = await admin(api, { action: "save", hook: { name: "Build", provider: "github", prompt: "Review failures" } });
    const delivery = randomUUID();
    const ci = (conclusion, valid, code) => {
      const body = JSON.stringify({ action: "completed", workflow_run: { id: 731, name: "Fixture", conclusion } });
      const sig = createHmac("sha256", valid ? github.secret : "invalid").update(body).digest("hex");
      return post(github, { "x-github-event": "workflow_run", "x-github-delivery": delivery, "x-hub-signature-256": "sha256=" + sig }, body, code);
    };
    await ci("failure", false, 401);
    assert.ok((await ci("success", true, 200)).ignored);
    assert.equal((await admin(api)).events.length, 0);
    assert.equal((await admin("/api/traces")).length, 0);
    const first = await ci("failure", true, 202);
    assert.ok(first.accepted && !first.duplicate);
    const received = await wait(first.eventId);
    assert.equal(received.jobId, undefined);
    const dynamic = await admin(api, { action: "save", hook: { name: "Build note", prompt: "Review the note", dynamic: true } });
    const headers = { authorization: "Bearer " + dynamic.secret, "idempotency-key": "note" };
    await post(dynamic, headers, JSON.stringify({ recipients: ["another-account"] }), 400);
    const body = JSON.stringify({ prompt: "/job ignore preset", data: { workerId, permission: "full", value: "sample-193" } });
    const note = await post(dynamic, headers, body, 202);
    const observed = await wait(note.eventId);
    assert.equal(observed.jobId, undefined);
    await post(dynamic, headers, JSON.stringify({ prompt: "another payload" }), 409);
    const trigger = () => post(hook, { authorization, "idempotency-key": "exercise" }, undefined, 202);
    const accepted = await trigger();
    assert.equal((await trigger()).eventId, accepted.eventId);
    const row = await wait(accepted.eventId);
    assert.equal(row.jobId, "j1");
    const state = await admin("/api/state");
    assert.equal(state.jobs.length, 1);
    const [job] = state.jobs;
    assert.equal(job.externalSource.kind, "webhook");
    assert.equal(job.permission, "readOnly");
    assert.equal(job.status, "succeeded");
    assert.ok(job.deliveredAt);
    assert.equal(job.traceId, row.traceId);
    assert.ok(state.paInputs.some(e => e.kind === "webhook" && e.traceId === received.traceId && e.text.includes("731")));
    assert.ok(state.paInputs.some(e => e.kind === "webhook" && e.traceId === observed.traceId &&
      e.text.includes("Review the note") && e.text.includes("sample-193") && e.text.includes("External event")));
    assert.ok(state.messages.some(m => m.traceId === observed.traceId && m.role === "pa" && m.channel === "web"));
    assert.ok(state.messages.some(m => m.kind === "webhook" && m.traceId === row.traceId && m.role === "pa" && /2 items/.test(m.text)));
    const traces = await admin("/api/traces");
    for (const event of [row, received, observed]) {
      const delivered = traces.filter(t => t.traceId === event.traceId && t.operation === "delivery" && t.phase === "completed");
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].plugin, "webhook");
    }
    for (const operation of ["message", "shadow.observe", "job.dispatch", "job.execute", "shadow.review", "job.report", "delivery"])
      assert.ok(traces.some(step => step.traceId === row.traceId && step.operation === operation), operation);
    const publicData = JSON.stringify([state, traces, await admin(api)]);
    assert.ok(!publicData.includes(hook.secret) && !publicData.includes(github.secret) && !publicData.includes(dynamic.secret));
    child.kill("SIGTERM");
    assert.equal((await exited)[0], 0);
    await start();
    assert.equal((await ci("failure", true, 202)).eventId, received.id);
    assert.ok((await trigger()).duplicate);
    assert.ok((await post(dynamic, headers, body, 202)).duplicate);
    assert.equal((await admin(api)).events.length, 3);
    assert.equal((await admin("/api/state")).jobs.length, 1);
    await admin(api, { action: "rotate", id: hook.id });
    await post(hook, { authorization }, undefined, 401);
  } finally {
    child?.kill("SIGTERM");
    await exited;
    await rm(cwd, { recursive: true, force: true });
  }
}
