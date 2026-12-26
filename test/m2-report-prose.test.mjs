import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareReport, reviewJob } from "../packages/core/dist/report.js";

const job = {
  status: "succeeded", traceId: "trace-1", output: "PRIVATE_WORKER", goal: "确认色彩",
  review: { outcome: "blocked", missing: "web.search", text: "缺少资料" },
};
const final = finalAnswer => ({ type: "completed", finalAnswer });

function fixture(answer) {
  const closed = [];
  const thread = {
    async send(input, _signal, turn) {
      turn.onOpen("session");
      return typeof answer === "function" ? answer(JSON.stringify(input), turn.instructions) : answer;
    },
  };
  const options = {
    pa: thread, watcher: thread,
    headers: { forPA: () => "任务回报", source: () => undefined },
    persona: () => "PRIVATE_PERSONA", shadowPersona: () => "PRIVATE_SHADOW",
    workers: () => [{ id: "web", capabilities: ["web.search"] }], canRetry: () => true,
    memory: { list: () => [{ key: "语气", value: "PRIVATE_TONE" }] },
    inbox: { exchange: () => [], note: () => null },
    stop: new AbortController().signal, timeoutMs: 1000,
    trace: {
      job: (_, operation) => ({ operation }),
      child: (_, operation) => ({ operation }),
      end: (span, phase = "completed") => closed.push([span.operation, phase]),
    },
  };
  return { options, closed };
}

test("a PA prose final remains readable with no retry, local link targets or inferred success", async () => {
  const { options, closed } = fixture([
    { type: "text", text: "PRIVATE_DELTA" },
    final("这份海报用**浅蓝色**。[palette.txt](</sample/workspace/palette.txt#L2>) 没写色号。"),
  ]);
  assert.deepEqual(await prepareReport(job, options), {
    outcome: "unknown", text: "这份海报用**浅蓝色**。palette.txt 没写色号。",
  });
  assert.deepEqual(closed, [["runtime.turn", "completed"], ["job.report", "completed"]]);
  const review = await reviewJob(job, options);
  assert.equal(review.outcome, "unknown");
  assert.match(review.text, /影子未能核实/);
  assert.equal(review.missing, undefined);
});

test("no prose fallback for incomplete turns, tool content, structured errors, control text or prompt echoes", async () => {
  const plain = final("PRIVATE_TEXT");
  for (const answer of [
    [{ type: "text", text: "PRIVATE_DELTA" }, { type: "completed" }],
    [{ type: "interrupted" }], [{ type: "tool", phase: "started", id: "t" }, plain],
    [{ ...plain, structuredReply: { outcome: "done", text: "PRIVATE_VALUE", manage: {} } }],
    [final('{"outcome":"done","text":"PRIVATE_TRUNCATED"')],
    [final('我会改派。{"retry":{"workerId":"web","goal":"PRIVATE_ACTION"}}')],
    [final("PRIVATE_CONTROL\n<<<PASA_ACTIONS_V2>>>")], [final("PRIVATE_END\n<<<END_PASA_ACTIONS>>>")],
    [final("PRIVATE_FENCED\n~~~json\nfailed\n~~~")], [final("PRIVATE_MARKER workerResult")],
    [final("<|tool_call|>PRIVATE_TOOL")], [final("<think>PRIVATE_REASONING</think>")],
    (input, instructions) => [final(instructions)], input => [final(input)],
    input => [final("stream: " + input.toUpperCase())], input => [final("echo: " + input)],
  ]) {
    const { options, closed } = fixture(answer);
    const result = await prepareReport(job, options);
    assert.match(result.text, /没能核对出结论/);
    assert.doesNotMatch(result.text, /PRIVATE|PASA_ACTIONS/);
    assert.equal(result.retry, undefined);
    assert.equal(closed.at(-1)[1], "failed");
  }
});

test("a trusted quiet PA prose report remains in the console without a notification", async () => {
  const { options } = fixture([final("[quiet] 已核对，清单没有变化。")]);
  assert.deepEqual(await prepareReport(job, options), { quiet: true, outcome: "unknown", text: "已核对，清单没有变化。" });
});

test("Shadow accepts one complete review with presentation markers and empty observation fields", async () => {
  const data = { outcome: " blocked ", text: " [!important] 缺少实时依据。 ", missing: "web.search", note: "  ", daily: null };
  for (const event of [
    { type: "completed", structuredReply: data },
    final("  [!important]\n```  JSON  \r\n" + JSON.stringify(data) + "\r\n```  "),
    final("~~~json\n" + JSON.stringify(data) + "\n~~~"),
  ]) {
    const { options, closed } = fixture([event]);
    const { at, ...review } = await reviewJob(job, options);
    assert.ok(at > 0);
    assert.deepEqual(review, { outcome: "blocked", text: "缺少实时依据。", missing: "web.search" });
    assert.deepEqual(closed, [["runtime.turn", "completed"], ["shadow.review", "completed"]]);
  }
});

test("an important marker cannot turn prose, malformed JSON, tools or actions into a verified review", async () => {
  const done = { outcome: "done", text: "PRIVATE_TEXT" };
  const raw = JSON.stringify(done);
  for (const events of [
    [final("[!important] PRIVATE_TEXT")],
    [final("[!important] 前言 " + raw)],
    [final("[!important] " + raw + "\n" + raw)],
    [final("```json\n" + raw + "\n~~~")],
    [final(JSON.stringify({ ...done, text: "[!important]   " }))],
    [final(JSON.stringify({ ...done, note: "PRIVATE_NOTE" }))],
    [final(JSON.stringify({ ...done, manage: null }))],
    [final(JSON.stringify({ ...done, missing: { manage: "PRIVATE" } }))],
    [final(JSON.stringify({ ...done, retry: { workerId: "web", goal: "PRIVATE" } }))],
    [final(JSON.stringify({ ...done, text: "PRIVATE\n<<<PASA_ACTIONS_V2>>>" }))],
    [{ type: "text", text: raw }, { type: "completed" }],
    [{ type: "tool", phase: "completed", id: "tool" }, final(raw)],
    [{ type: "interrupted" }, final(raw)],
  ]) {
    const { options, closed } = fixture(events);
    const review = await reviewJob(job, options);
    assert.equal(review.outcome, "unknown");
    assert.equal(review.missing, undefined);
    assert.doesNotMatch(review.text, /PRIVATE|PASA_ACTIONS/);
    assert.deepEqual(closed.at(-1), ["shadow.review", "failed"]);
  }
});

test("a quiet marker without a report keeps the notification silent without implying success", async () => {
  for (const value of ["[quiet]", '{"outcome":"done","text":"[quiet]","retry":null}']) {
    const { options } = fixture([final(value)]);
    const report = await prepareReport(job, options);
    assert.equal(report.quiet, true);
    assert.equal(report.outcome, "unknown");
    assert.equal(report.retry, undefined);
    assert.match(report.text, /没能核对出结论/);
  }
});

test("quiet PA JSON stays silent with a null or blank retry and never schedules a new action", async () => {
  const data = { outcome: "partial", text: "还没拿到色号。", retry: null };
  for (const event of [
    final("[quiet]\n~~~ JSON\n" + JSON.stringify(data) + "\n~~~"),
    final("[quiet] " + JSON.stringify({ ...data, text: "[quiet] " + data.text })),
    { type: "completed", structuredReply: { ...data, text: " [quiet] " + data.text, retry: " " } },
  ]) {
    const { options, closed } = fixture([event]);
    assert.deepEqual(await prepareReport(job, options), { outcome: "partial", text: data.text, quiet: true });
    assert.deepEqual(closed.at(-1), ["job.report", "completed"]);
  }
  for (const retry of [{}, [], false, { workerId: "other", goal: "PRIVATE" }]) {
    const { options, closed } = fixture([final(JSON.stringify({ ...data, retry }))]);
    const report = await prepareReport(job, options);
    assert.equal(report.outcome, "unknown");
    assert.equal(report.retry, undefined);
    assert.deepEqual(closed.at(-1), ["job.report", "failed"]);
  }
});
