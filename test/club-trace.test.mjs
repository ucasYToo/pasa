import test from "node:test";
import assert from "node:assert/strict";
import { clubRounds, clubTotals } from "../packages/channel-web/public/club-trace.js";

const first = {
  id: "j1", traceId: "request", workerId: "editor", goal: "检查文章标题", status: "succeeded",
  createdAt: 100, updatedAt: 140, output: "发现一处错字", deliveredAt: 160,
  report: { outcome: "done", text: "已经找到错字。" },
};

test("a Mesh sender sees the local assignment, wait, released answer and PA reply only", () => {
  const target = { ...first, workerId: "pack." + "f".repeat(32), sessionId: "PRIVATE" };
  const [round] = clubRounds([target], [
    event(1, "start", "job.dispatch", "started", {actor:"pa"}),
    event(2, "wait", "job.execute", "started"),
    event(3, "turn", "runtime.turn", "started", { sessionId: "PRIVATE" }),
    event(4, "tool", "tool", "completed", { toolName: "PRIVATE" }),
    event(5, "call", "model", "observed", { runtime:"PRIVATE" }),
    event(6, "wait", "job.execute", "completed", { durationMs: 4 }),
  ]);
  assert.deepEqual(round.rows.map(row => row.kind), ["input", "run", "output", "report"]);
  assert.equal(round.rows[1].title, "Mesh");
  assert.equal(round.rows[1].duration, 4);
  assert.equal(round.rows[2].text, first.output);
  assert.equal(round.attempts.length, 0);
  assert.doesNotMatch(JSON.stringify(round), /PRIVATE/);
});
function event(sequence, spanId, operation, phase, extra = {}) {
  return {
    traceId: "request", jobId: "j1", actor: "worker", runtime: "script", spanId, operation, sequence, phase,
    occurredAt: 100 + sequence, durationMs: null, ...extra,
  };
}

test("Club joins by job and trace, merges tool spans and counts a nested turn only once", () => {
  const trace = [
    event(1, "task", "job.dispatch", "started", { actor: "pa" }),
    event(2, "exec", "job.execute", "started"),
    event(3, "turn", "runtime.turn", "started", { parentSpanId: "exec", sessionId: "worker-session" }),
    event(4, "usage", "model", "observed", { parentSpanId: "turn",
      usage: { inputTokens: 46, outputTokens: 11, cachedInputTokens: 0, costUSD: 0, hidden: "PRIVATE" } }),
    event(5, "a", "tool", "started", { toolName: "read_file", arguments: "PRIVATE" }),
    event(6, "b", "tool", "started"),
    event(7, "b", "tool", "failed", { toolName: "PRIVATE/path", result: "PRIVATE", durationMs: 1 }),
    event(8, "a", "tool", "completed", { durationMs: 3 }),
    event(9, "report", "model", "observed", { actor: "pa", usage: { inputTokens: 999 } }),
    event(10, "sibling", "tool", "started", { jobId: "j2", toolName: "PRIVATE" }),
    event(11, "other", "tool", "started", { traceId: "other", toolName: "PRIVATE" }),
    event(12, "review", "tool", "started", { actor: "shadow", toolName: "PRIVATE" }),
    event(13, "turn", "runtime.turn", "completed", { parentSpanId: "exec", durationMs: 10 }),
    event(14, "exec", "job.execute", "completed", { durationMs: 12 }),
    event(45, "summary", "job.report", "started", { actor: "pa" }),
    event(55, "summary", "job.report", "completed", { actor: "pa", durationMs: 10 }),
  ];
  const rounds = clubRounds([{ ...first, key: "PRIVATE", review: { text: "PRIVATE" } }], trace.reverse());
  const rows = rounds[0].rows;
  assert.deepEqual(rows.map(r => r.kind), ["input", "run", "model", "tool", "tool", "output", "report"]);
  assert.deepEqual(rows.map(r => r.at), [101,102,104,105,106,140,160]);
  assert.equal(rows[0].text, first.goal);
  assert.equal(rows[1].sessionId, "worker-session");
  assert.deepEqual(rounds[0].attempts, [
    { traceId: "request", spanId: "turn", phase: "completed", occurredAt: 103 },
  ]);
  assert.equal(rows[3].text, "read_file");
  assert.equal(rows[3].duration, 3);
  assert.equal(rows[4].phase, "failed");
  assert.match(rows[4].text, /未报告/);
  assert.equal(rows[5].text, first.output);
  assert.equal(rows[6].text, first.report.text);
  assert.equal(rows[6].state, "已送达");
  assert.doesNotMatch(JSON.stringify(rounds), /PRIVATE/);
  assert.deepEqual(clubTotals(rounds), {
    duration: 12, model: 1, tool: 2, inputTokens: 46, outputTokens: 11, cachedInputTokens: 0, costUSD: 0,
  });
});

test("a continued job remains a separate round and an interrupted attempt is retained", () => {
  const next = { ...first, id: "j2", traceId: "continued", continueFrom: first.id, status: "failed",
    createdAt: 180, updatedAt: 230, output: "PRIVATE raw error", report: { text: "暂时无法核实", quiet: true }, deliveredAt: 240 };
  const turn = (...args) => ({ ...event(...args), traceId: "continued", jobId: "j2" });
  const rounds = clubRounds([first, next], [
    turn(90, "try-1", "job.execute", "started"),
    turn(100, "try-1", "job.execute", "interrupted"),
    turn(105, "resume", "job.resume", "completed", { actor: "pa" }),
    turn(110, "try-2", "job.execute", "started"),
    turn(120, "try-2", "job.execute", "failed", { durationMs: 10 }),
  ]);
  assert.deepEqual(rounds.map(r => [r.index, r.id]), [[1, "j1"], [2, "j2"]]);
  assert.deepEqual(rounds[1].attempts, []); // An execution can fail before opening the runtime.
  assert.deepEqual(rounds[1].rows.map(r => r.kind), ["input", "run", "control", "run", "output", "report"]);
  assert.equal(rounds[1].rows[1].phase, "interrupted");
  assert.equal(rounds[1].rows[1].duration, null);
  assert.equal(rounds[1].rows[4].phase, "failed");
  assert.match(rounds[1].rows.at(-1).state, /静默/);
  assert.doesNotMatch(JSON.stringify(rounds), /PRIVATE/);
  assert.deepEqual(clubTotals(rounds), { model: 0, tool: 0, duration: 10 });
});

test("an active job does not invent a model call, tool duration or final answer", () => {
  const active = { id: "j1", traceId: "request", status: "running", goal: "继续核对", createdAt: 100 };
  const trace = [
    event(1, "turn", "runtime.turn", "started"),
    event(2, "call", "tool", "started", { toolName: "search" }),
  ];
  const pending = clubRounds([active], trace);
  assert.deepEqual(pending[0].attempts, [
    { traceId: "request", spanId: "turn", phase: "started", occurredAt: 101 },
  ]);
  assert.deepEqual(pending[0].rows.map(row => row.kind), ["input", "run", "tool"]);
  assert.equal(pending[0].rows.at(-1).duration, null);
  assert.deepEqual(clubTotals(pending), { model: 0, tool: 1 });
  trace.push(event(3, "call", "tool", "completed", { durationMs: 0 }));
  const update = clubRounds([active], trace);
  assert.equal(update[0].rows.at(-1).key, pending[0].rows.at(-1).key);
  assert.equal(update[0].rows.at(-1).duration, 0);
  assert.deepEqual(clubRounds([], trace), []);
});

test("Worker turn links follow the actual runtime spans across recovery and continuation", () => {
  const next = { ...first, id: "j2", traceId: "follow", continueFrom: "j1" };
  const turn = (n, span, phase, extra = {}) => event(n, span, "runtime.turn", phase, {
    sessionId: "shared", input: "PRIVATE", ...extra,
  });
  const records = [
    event(1, "execution", "job.execute", "started"),
    turn(2, "initial", "started", { parentSpanId: "execution" }),
    turn(3, "initial", "interrupted", { parentSpanId: "execution" }),
    event(4, "execution", "job.execute", "interrupted"),
    turn(5, "review", "completed", { actor: "shadow" }),
    turn(6, "delivery", "completed", { actor: "pa" }),
    event(7, "resume", "job.resume", "completed", { actor: "pa" }),
    event(8, "again", "job.execute", "started"),
    turn(9, "resumed", "started", { parentSpanId: "again" }),
    turn(10, "resumed", "completed", { parentSpanId: "again" }),
    event(11, "again", "job.execute", "completed"),
    turn(12, "wrong-request", "completed", { traceId: "follow" }),
    turn(13, "sibling", "completed", { jobId: "j3" }),
    turn(14, "continued", "started", { traceId: "follow", jobId: "j2" }),
    turn(15, "continued", "failed", { traceId: "follow", jobId: "j2" }),
  ];
  const rounds = clubRounds([first, next], records.reverse());
  assert.deepEqual(rounds[0].attempts, [
    { traceId: "request", spanId: "initial", phase: "interrupted", occurredAt: 102 },
    { traceId: "request", spanId: "resumed", phase: "completed", occurredAt: 109 },
  ]);
  assert.deepEqual(rounds[1].attempts, [
    { traceId: "follow", spanId: "continued", phase: "failed", occurredAt: 114 },
  ]);
  assert.doesNotMatch(JSON.stringify(rounds), /PRIVATE/);
});

test("a locally completed Mesh lookup is not yet delivered to the other node", () => {
  const item = { id:"j6",traceId:"trace",permission:"readOnly",externalSource:{kind:"consult"},
    status:"succeeded",createdAt:3,updatedAt:4,deliveredAt:5,report:{outcome:"done",text:"local draft"} };
  const [round] = clubRounds([item], []);
  assert.equal(round.lookup, true);
  assert.match(round.rows.find(row=>row.kind==="report").state,/Mesh/);
});
