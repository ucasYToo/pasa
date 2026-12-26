import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { launch, mockClaude, storedTraces } from "./web-host.mjs";

const privateData = /TEST_PROMPT_|BUILD-REPORT-|REPORT_SAMPLE_37|VERIFIED_SAMPLE_37|REVIEW_SAMPLE_37|VERIFY-j|已汇总 37|核实后确认|我去核实|汇总报告|只核对授权来源|先回应，再给结论/;

// Observe the actual runtime boundary. The probe logs only role markers and capabilities,
// never the complete system instructions, user requests, or model inputs.
const mock = String.raw`
import { appendFileSync } from "node:fs";
const tags = ["PA", "SHADOW", "WORKER"].filter(role => system.includes("TEST_PROMPT_" + role));
const data = input.startsWith("{") ? JSON.parse(input) : {};
const observer = system.includes("影子 Shadow");
const ask = /^VERIFY-(j\d+)$/.exec(userText);
let result = "NO_EVIDENCE";
let stage = "unexpected";
if (input.includes("【Pasa 启动事件】")) {
  stage = "startup";
  result = "我上线了。";
} else if (/^\/job BUILD-REPORT-\d+$/.test(userText)) {
  stage = "delegate";
  const goal = userText.slice("/job ".length);
  const id = Number(input.match(/从 (\d+) 开始/)[1]);
  result = "我去安排。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({ jobs: [{ id, goal }] }) + "\n<<<END_PASA_ACTIONS>>>";
} else if (/^BUILD-REPORT-\d+$/.test(input)) {
  stage = "worker";
  result = "REPORT_SAMPLE_37";
} else if (observer && data.snapshot) {
  stage = "started";
  result = "[quiet]";
} else if (observer && data.request) {
  stage = data.request.startsWith("/job") ? "observeJob" : "observe";
  result = JSON.stringify({ note: "" });
} else if (observer && data.workerResult === "REPORT_SAMPLE_37") {
  stage = "review";
  result = JSON.stringify({ outcome: "done", text: "REVIEW_SAMPLE_37" });
} else if (!observer && data.workerResult === "REPORT_SAMPLE_37" && data.shadowReview?.text === "REVIEW_SAMPLE_37") {
  stage = "report";
  result = JSON.stringify({ outcome: "done", text: "已汇总 37 人" });
} else if (ask) {
  stage = "ask";
  const shadow = { key: "verify-" + ask[1], question: ask[1] + " 报告" };
  result = "我去核实。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({ shadow }) + "\n<<<END_PASA_ACTIONS>>>";
} else if (data.evidence && data.question && !data.requestId && input.includes("REPORT_SAMPLE_37")) {
  stage = "verify";
  result = tags.includes("SHADOW") ? "VERIFIED_SAMPLE_37" : "资料待核对";
} else if (data.evidence && input.includes("REPORT_SAMPLE_37")) {
  stage = "answer";
  result = data.shadowOpinion === "VERIFIED_SAMPLE_37" ? "核实后确认 37 人" : "报告写明 37 人";
}
appendFileSync(new URL("calls.jsonl", import.meta.url), JSON.stringify({
  cwd: process.cwd(),
  model: get("--model"), effort: get("--effort"),
  session_id, stage, tags, tools: get("--tools"), promptInInput: input.includes("TEST_PROMPT_"),
}) + "\n");
`;

async function exercise(app, cwd, n, custom) {
  const { api, state } = app;
  const calls = join(cwd, "calls.jsonl");
  const root = await realpath(cwd);
  const pa = custom ? join(root, "主工作区") : root;
  const worker = custom ? join(root, "editor project") : join(root, "workers", "default");
  await writeFile(calls, "");
  const jobId = "j" + n;
  const requestId = "ask-" + n;
  await api("messages", { id: "build-" + n, text: "/job BUILD-REPORT-" + n }, 202);
  const complete = await state(s => s.jobs.find(j => j.id === jobId)?.deliveredAt);
  const job = complete.jobs.find(j => j.id === jobId);
  assert.equal(job.output, "REPORT_SAMPLE_37");
  assert.deepEqual(job.report, { outcome: "done", text: "已汇总 37 人" });
  const delivered = complete.messages.filter(m => m.replyTo === "build-" + n);
  assert.deepEqual(delivered.map(m => [m.role, m.kind, m.jobIds]), [
    ["pa", "dispatch", [jobId]], ["pa", "report", [jobId]],
  ]);
  assert.equal(delivered[1].text, job.report.text);

  await api("messages", { id: requestId, text: "VERIFY-" + jobId }, 202);
  const finished = await state(s => s.shadowInbox.active === 0
    && s.checks.some(c => c.question === jobId + " 报告" && c.status === "sent"));
  const check = finished.checks.find(c => c.question === jobId + " 报告");
  const replies = finished.messages.filter(m => m.role === "pa" && m.replyTo === requestId);
  assert.equal(replies.length, 2);
  const opinion = finished.paInputs.find(input => input.traceId === check.traceId && input.kind === "brief");
  assert.equal(opinion.text, custom ? "VERIFIED_SAMPLE_37" : "资料待核对");
  assert.match(replies[0].text, /我去核实/);
  assert.match(replies[1].text, custom ? /核实后确认 37 人/ : /报告写明 37 人/);
  assert.ok(replies[1].text.includes("来源 " + jobId));
  assert.ok(replies.every(m => m.traceId === check.traceId && m.status === "sent"));

  const latest = (await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    .filter(c => c.stage !== "startup");
  const roles = { delegate: "pa", observeJob: "shadow", worker: "worker", started: "shadow", verify: "shadow", review: "shadow", report: "pa", ask: "pa", observe: "shadow",
    answer: "pa" };
  // The observer runs concurrently with the request. Match it by session, never by arrival order.
  assert.deepEqual(latest.map(c => c.stage).sort(), Object.keys(roles).sort());
  const choices = { pa: ["sonnet", "low"], shadow: ["opus", "high"], worker: ["haiku", null] };
  for (const call of latest) {
    assert.deepEqual([call.model, call.effort], custom ? choices[roles[call.stage]] : [null, null], call.stage);
    assert.deepEqual(call.tags, custom ? [roles[call.stage].toUpperCase()] : []);
    assert.equal(call.tools, call.stage === "worker" ? "Read,Glob,Grep" : "");
    assert.equal(call.promptInInput, false);
    assert.equal(call.cwd, call.stage === "worker" ? worker : pa);
  }
  // One PA, one Shadow and the Worker. Resuming must never merge distinct roles.
  assert.equal(new Set(latest.map(c => c.session_id)).size, 3);
  for (const role of ["pa", "shadow", "worker"]) {
    assert.equal(new Set(latest.filter(c => roles[c.stage] === role).map(c => c.session_id)).size, 1);
  }
  assert.equal(finished.session.runtimeSessionId, latest.find(c => c.stage === "ask").session_id);

  const traces = await api("traces");
  assert.doesNotMatch(JSON.stringify(traces), privateData);
  const turns = traces.filter(e => [check.traceId, job.traceId].includes(e.traceId)
    && e.operation === "runtime.turn" && e.phase === "started");
  const pending = latest.slice();
  const stages = turns.map(turn => {
    const position = pending.findIndex(c => c.session_id === turn.sessionId);
    assert.ok(position >= 0);
    const [ { stage } ] = pending.splice(position, 1);
    assert.equal(turn.actor, roles[stage]);
    assert.equal(turn.traceId, ["delegate", "observeJob", "worker", "started", "review", "report"].includes(stage) ? job.traceId : check.traceId);
    return stage;
  });
  assert.equal(stages.filter(s => s === "observe").length, 1);
  assert.ok(stages.indexOf("started") < stages.indexOf("review"));
  assert.deepEqual(stages.filter(s => s !== "observe" && s !== "observeJob" && s !== "started"),
    ["delegate", "worker", "review", "report", "ask", "verify", "answer"]);
  assert.ok(traces.some(e => e.traceId === check.traceId && e.operation === "shadow.observe" && e.phase === "completed"));
}

test("Web prompt edits reach PA, independent Shadow and Worker processes after apply and restart", { timeout: 25000 }, async t => {
  const cwd = await mockClaude(t, mock);
  let settings;
  const app = await launch(cwd, t.signal);
  try {
    ({ settings } = await app.api("settings"));
    assert.equal(settings.paPrompt, "");
    assert.equal(settings.shadowPrompt, "");
    await exercise(app, cwd, 1, false);
    const tooLong = "a".repeat(16_001);
    for (const invalid of [{ paPrompt: tooLong }, { shadowPrompt: tooLong },
      { workers: [{ ...settings.workers[0], instructions: tooLong }] }]) {
      await app.api("settings", { ...settings, ...invalid }, 400);
    }
    settings.paPrompt = "先回应，再给结论。TEST_PROMPT_PA";
    settings.shadowPrompt = "只核对授权来源。TEST_PROMPT_SHADOW";
    Object.assign(settings.pa, { model: "sonnet", effort: "low" });
    Object.assign(settings.shadow, { model: "opus", effort: "high" });
    settings.workers[0].model = "haiku";
    settings.pa.cwd = join(cwd, "主工作区");
    settings.workers[0].cwd = join(cwd, "editor project");
    await mkdir(settings.pa.cwd);
    await mkdir(settings.workers[0].cwd);
    // The PA roster may contain a short public description of the Worker.
    settings.workers[0].instructions = "汇总报告。".repeat(65) + "TEST_PROMPT_WORKER";
    const saved = await app.api("settings", settings);
    assert.equal(saved.pending, true);
    assert.equal(saved.active.paPrompt, "");
    assert.deepEqual(saved.settings, settings);
    await app.apply();
    assert.deepEqual((await app.api("settings")).active, settings);
    await exercise(app, cwd, 2, true);
  } finally {
    await app.stop();
  }

  const next = await launch(cwd, t.signal);
  try {
    assert.deepEqual((await next.api("settings")).active, settings);
    await exercise(next, cwd, 3, true);
  } finally {
    await next.stop();
  }
  assert.doesNotMatch(JSON.stringify(storedTraces(cwd)), privateData);
});
