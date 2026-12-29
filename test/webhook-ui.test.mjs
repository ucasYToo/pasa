import assert from "node:assert/strict";
import { test } from "node:test";
import { paTimeline, requests, requestSteps } from "../packages/channel-web/public/admin.js";
import { taskRows, taskTarget, meshMessages } from "../packages/channel-web/public/panels.js";
import { clubRounds } from "../packages/channel-web/public/club-trace.js";
import { exampleRequest, webhookInputs } from "../packages/channel-web/public/webhooks.js";

const root = { actor: "user", operation: "message", phase: "started", plugin: "webhook", spanId: "ingress",
  traceId: "build", sessionId: "primary", occurredAt: 100, id: "e1" };
const input = { name: "Build", text: "Review CI", kind: "webhook", traceId: root.traceId, spanId: root.spanId };
const job = { id: "j1", goal: "Review a run", createdAt: 120, updatedAt: 130, deliveredAt: 135, traceId: root.traceId,
  externalSource: { kind: "webhook", name: "Build", nodeId: "hook", requestId: "visit" },
  status: "succeeded", workerId: "reviewer", report: { text: "Done" }, permission: "readOnly" };
const reply = { id: "reply", role: "pa", traceId: root.traceId, at: 140, kind: "webhook", text: "Done", jobIds: ["j1"] };
const data = { paInputs: [input], session: { sessionId: "primary" }, messages: [reply], jobs: [job] };
const traces = [root,
  { ...root, id: "e2", actor: "pa", operation: "runtime.turn", phase: "completed", occurredAt: 110, parentSpanId: root.spanId, spanId: "turn", plugin: "core" },
  { ...root, id: "e3", phase: "completed", occurredAt: 120 },
];

test("Webhook arrivals and PA replies have one place each in PA history, with links to both actors", () => {
  const timeline = paTimeline(data, traces);
  assert.deepEqual(timeline.map(s => s.label), ["回复", "模型", "Webhook"]);
  assert.equal(timeline.at(-1).text, input.text);
  assert.match(timeline[1].text, /Webhook/);
  const steps = requestSteps(requests(data, traces)[0]);
  assert.equal(steps[0].title, "Webhook · Build");
  assert.equal(steps.filter(s => s.text === "Done").length, 1);
  const rows = taskRows({ data, traces });
  assert.equal(rows.length, 2);
  const trigger = rows.find(r => r.type === "trigger");
  assert.equal(trigger.source.channel, "webhook");
  assert.equal(trigger.title, "Webhook · Build");
  assert.equal(taskTarget(trigger), "pa/trace/build");
  assert.match(taskTarget(rows.find(r => r.type === "job")), /reviewer/);
  const [round] = clubRounds([job], traces);
  assert.match(round.rows.find(r => r.kind === "report").state, /Webhook/);
  const [visit] = meshMessages({ ...data, meshInbox: [{ ...job.externalSource, traceId: root.traceId, jobId: job.id }] });
  assert.deepEqual(visit.jobIds, []);
});

test("A webhook projection requires a matching trusted root and never invents old content", () => {
  for (const changed of [{ actor: "worker" }, { parentSpanId: "nested" }, { plugin: "assistant" }]) {
    assert.equal(webhookInputs(data, [{ ...root, ...changed }]).size, 0);
  }
  for (const paInputs of [[], [{ ...input, traceId: "other" }], [{ ...input, spanId: "other" }], [{ ...input, kind: "schedule" }]]) {
    const entry = paTimeline({ ...data, paInputs }, traces).at(-1);
    assert.equal(entry.label, "Webhook");
    assert.doesNotMatch(entry.text, /Review CI/);
  }
});

test("Webhook request examples reference an environment variable and exclude private configuration", () => {
  const url = "http://127.0.0.1:12345/webhooks/" + "a".repeat(32);
  const hook = { name: "private-name", secret: "private-key", prompt: "private-prompt" };
  const fixed = exampleRequest(hook, url);
  const dynamic = exampleRequest({ ...hook, dynamic: true }, url);
  const github = exampleRequest({ ...hook, provider: "github" }, url);
  for (const code of [fixed, dynamic, github]) {
    assert.ok(code.includes(url));
    assert.match(code, /PASA_WEBHOOK_SECRET/);
    assert.doesNotMatch(code, /private-/);
  }
  assert.doesNotMatch(fixed, /--data/);
  assert.match(dynamic, /--data.*prompt.*data/);
  assert.match(github, /createHmac\('sha256'/);
  assert.match(github, /X-GitHub-Delivery/);
  assert.match(github, /X-Hub-Signature-256/);
  assert.throws(() => exampleRequest(hook, url + "'"), TypeError);
});
