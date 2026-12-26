import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { launch, mockClaude, storedTraces } from "./web-host.mjs";

const template = "先给结论。PRIVATE_TEMPLATE";
const persona = "自称小弦。PRIVATE_PERSONA";
const rule = {
  id: "weekday", time: "09:00", days: [1, 2, 3, 4, 5], enabled: true,
  prompt: "像朋友一样轻快地汇总进行中的任务。PRIVATE_TONE",
};
const sensitive = /PRIVATE_|小弦|早报|审校|核对样本|控制块|PASA_ACTIONS|pasa-manage/;

// Each simulated turn only answers when the actual runtime received the expected
// configuration. All user messages are plain text. Only the synthetic model emits actions.
const script = String.raw`
const control = body => "模型自报成功。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(body) + "\n<<<END_PASA_ACTIONS>>>";
const change = manage => control({ manage });
const ask = userText;
const onboarding = system.includes("一次性引导");
const manager = system.includes("name: pasa-manage");
const pa = system.includes("PRIVATE_TEMPLATE");
const updated = system.includes("PRIVATE_PERSONA");
const data = input.startsWith("{") ? JSON.parse(input) : {};
const shadow = !manager && !pa && get("--tools") === "" && system.includes("影子 Shadow");
let result = "UNEXPECTED_CONTEXT";
if (shadow && data.request) {
  result = JSON.stringify({ note: "" });
} else if (shadow && data.workerResult === "PRIVATE_REPORT_37") {
  result = JSON.stringify({ outcome: "done", text: "PRIVATE_REVIEW_37" });
} else if (!manager && pa && get("--tools") === "" && data.workerResult === "PRIVATE_REPORT_37"
           && data.shadowReview?.text === "PRIVATE_REVIEW_37") {
  result = JSON.stringify({ outcome: "done", text: "本次审校共 37 人。" });
} else if (manager && get("--tools") === "" && pa) {
  if (ask === "以后叫小弦，先这样。" && onboarding && !updated) {
    result = change({ op: "prompt", role: "pa", text: "自称小弦。PRIVATE_PERSONA", finish: true });
  } else if (ask === "工作日早上九点用轻快语气做在办任务早报。" && !onboarding && updated) {
    result = change({ op: "schedule", id: "weekday", time: "09:00", days: [1,2,3,4,5],
      prompt: "像朋友一样轻快地汇总进行中的任务。PRIVATE_TONE" });
  } else if (ask === "早报改到九点半。" && !onboarding && updated && system.includes("PRIVATE_TONE")) {
    result = change({ op: "schedule", id: "weekday", time: "09:30" });
  } else if (ask === "暂停早报。") {
    result = change({ op: "schedule", id: "weekday", enabled: false });
  } else if (ask === "试试未知操作。") {
    result = change({ op: "PRIVATE_UNKNOWN", finish: true });
  } else if (ask === "给审校更换运行时。") {
    result = change({ op: "worker", id: "proof", name: "变更", instructions: "PRIVATE_OVERRIDE", runtime: "fake-echo" });
  } else if (ask === "创建一位审校。") {
    result = change({ op: "worker", id: "proof", name: "审校", instructions: "核对样本。PRIVATE_ROLE" });
  } else if (ask === "请派审校检查数据。" && system.includes("PRIVATE_ROLE")) {
    result = control({ jobs: [{ key: "proof-job", goal: "PRIVATE_JOB", workerId: "proof" }] });
  } else if (ask === "让影子核实报告时保留样本单位。") {
    result = change({ op: "prompt", role: "shadow", text: "保留样本单位。PRIVATE_SHADOW" });
  } else if (ask === "请核实 j1 的报告。") {
    result = control({ shadow: { key: "proof-check", question: "j1 报告" } });
  }
} else if (!manager && !pa && get("--tools") === "Read,Glob,Grep"
           && input === "PRIVATE_JOB" && system.includes("PRIVATE_ROLE")) {
  result = "PRIVATE_REPORT_37";
} else if (!manager && !pa && get("--tools") === ""
           && system.includes("PRIVATE_SHADOW") && input.includes("PRIVATE_REPORT_37")) {
  result = "PRIVATE_VERIFIED_37";
} else if (!manager && pa && get("--tools") === "" && input.includes("PRIVATE_VERIFIED_37")) {
  result = "核实后共 37 人。";
}
`;

async function withHost(t, cwd, run) {
  const app = await launch(cwd, t.signal);
  try {
    await run(app);
    assert.doesNotMatch(JSON.stringify(await app.api("traces")), sensitive);
  } finally {
    await app.stop();
  }
  assert.doesNotMatch(JSON.stringify(storedTraces(cwd)), sensitive);
}

async function chat(app, id, text, expected = "sent") {
  await app.api("messages", { id, text }, 202);
  const reply = s => s.messages.find(m => m.role === "pa" && m.replyTo === id && m.status !== "pending");
  const state = await app.state(reply);
  const row = reply(state);
  assert.equal(row.status, expected, row.text);
  assert.doesNotMatch(row.text, /PASA_ACTIONS|UNEXPECTED_CONTEXT/);
  return row;
}

async function manage(app, id, text, receipt, failed = false) {
  const row = await chat(app, id, text, failed ? "failed" : "sent");
  assert.match(row.text, receipt);
  assert.doesNotMatch(row.text, /模型自报成功|PRIVATE_OVERRIDE|PRIVATE_UNKNOWN/);
  const events = (await app.api("traces")).filter(e => e.traceId === row.traceId);
  const spans = events.filter(e => e.operation === "manage");
  assert.deepEqual(spans.map(e => e.phase), ["started", failed ? "failed" : "completed"]);
  assert.equal(spans[0].causationId,
    events.find(e => e.actor === "pa" && e.operation === "runtime.turn" && e.phase === "completed").id);
  const { active, settings, pending } = await app.api("settings");
  assert.equal(pending, false);
  assert.deepEqual(active, settings);
  return active;
}

test("PA onboarding appends to the template once, then chat and Web edit the same persistent reminder", {
  timeout: 25_000,
}, async t => {
  const cwd = await mockClaude(t, script, { paPrompt: template });
  const original = await readFile(join(cwd, "profile.json"), "utf8");
  await withHost(t, cwd, async app => {
    assert.equal((await app.api("state")).bootstrap, true);
    const before = (await app.api("settings")).active;
    const denied = await manage(app, "unknown", "试试未知操作。", /管理操作失败/, true);
    assert.deepEqual(denied, before);
    assert.equal((await app.api("state")).bootstrap, true);
    const updated = await manage(app, "intro", "以后叫小弦，先这样。", /指令已更新/);
    assert.equal(updated.paPrompt, template + "\n" + persona);
    assert.equal((await app.api("state")).bootstrap, false);
    const created = await manage(app, "create", "工作日早上九点用轻快语气做在办任务早报。", /周一至周五 09:00/);
    assert.deepEqual(created.schedules, [rule]);
  });
  await withHost(t, cwd, async app => {
    assert.equal((await app.api("state")).bootstrap, false);
    assert.deepEqual((await app.api("settings")).active.schedules, [rule]);
    const later = { ...rule, time: "09:30" };
    const updated = await manage(app, "change", "早报改到九点半。", /09:30/);
    assert.deepEqual(updated.schedules, [later]);
    const paused = await manage(app, "pause", "暂停早报。", /已暂停/);
    assert.deepEqual(paused.schedules, [{ ...later, enabled: false }]);
    await app.api("schedules", { id: rule.id, prompt: "PRIVATE_OVERRIDE" }, 400);
    const resume = await app.api("schedules", { id: rule.id, enabled: true });
    assert.deepEqual(resume.active.schedules, [later]);
    const stop = await app.api("schedules", { id: rule.id, enabled: false });
    assert.deepEqual(stop.active.schedules, paused.schedules);
    const removed = await app.api("schedules", { id: rule.id, remove: true });
    assert.deepEqual(removed.active.schedules, []);
    assert.deepEqual(removed.settings.schedules, []);
  });
  await withHost(t, cwd, async app => {
    const { active, promptDefaults } = await app.api("settings");
    assert.equal(promptDefaults.pa, template);
    assert.equal(active.paPrompt, template + "\n" + persona);
    assert.deepEqual(active.schedules, []);
    assert.equal((await app.api("state")).bootstrap, false);
  });
  assert.equal(await readFile(join(cwd, "profile.json"), "utf8"), original);
});

test("managed roles take effect on the next real dispatch and Shadow turn without granting runtime changes", {
  timeout: 25_000,
}, async t => {
  const cwd = await mockClaude(t, script, { paPrompt: template });
  const member = { id: "proof", name: "审校", instructions: "核对样本。PRIVATE_ROLE", runtime: "inherit", cwd: "", timeoutMs: 0 };
  await withHost(t, cwd, async app => {
    const created = await manage(app, "worker", "创建一位审校。", /审校.*proof/);
    assert.deepEqual(created.workers.find(w => w.id === member.id), member);
    const denied = await manage(app, "escalate", "给审校更换运行时。", /管理操作失败/, true);
    assert.deepEqual(denied, created);
    const receipt = await chat(app, "dispatch", "请派审校检查数据。");
    assert.equal(receipt.kind, "dispatch");
    assert.deepEqual(receipt.jobIds, ["j1"]);
    const state = await app.state(s => s.jobs[0]?.deliveredAt);
    assert.equal(state.jobs.length, 1);
    assert.equal(state.jobs[0].workerId, member.id);
    assert.equal(state.jobs[0].traceId, receipt.traceId);
    assert.equal(state.jobs[0].output, "PRIVATE_REPORT_37");
    assert.deepEqual(state.jobs[0].report, { outcome: "done", text: "本次审校共 37 人。" });
    const delivery = state.messages.filter(m => m.replyTo === "dispatch");
    assert.deepEqual(delivery.map(m => [m.role, m.kind, m.jobIds]), [
      ["pa", "dispatch", ["j1"]], ["pa", "report", ["j1"]],
    ]);
    assert.ok(delivery.every(m => m.status === "sent" && m.traceId === receipt.traceId));
    assert.equal(delivery[1].text, state.jobs[0].report.text);
    assert.doesNotMatch(JSON.stringify(delivery), /PRIVATE_REPORT_|PRIVATE_REVIEW_|PASA_ACTIONS/);
    const updated = await manage(app, "shadow", "让影子核实报告时保留样本单位。", /指令已更新/);
    assert.equal(updated.shadowPrompt, "保留样本单位。PRIVATE_SHADOW");
    const ack = await chat(app, "verify", "请核实 j1 的报告。");
    const checked = await app.state(s => s.checks.some(c => c.status === "sent" && c.traceId === ack.traceId));
    assert.ok(checked.messages.some(m => m.replyTo === "verify" && m.text.includes("核实后共 37 人。")));
  });
  await withHost(t, cwd, async app => {
    const { active } = await app.api("settings");
    assert.deepEqual(active.workers.find(w => w.id === member.id), member);
    assert.equal(active.shadowPrompt, "保留样本单位。PRIVATE_SHADOW");
  });
});

test("bootstrap survives an interruption and the generated role skill excludes private settings", async t => {
  const cwd = await mockClaude(t, script, { paPrompt: template });
  const file = join(cwd, "state.sqlite.agents", "pa", ".claude", "skills", "pasa-manage", "SKILL.md");
  await withHost(t, cwd, async app => {
    assert.equal((await app.api("state")).bootstrap, true);
    const skill = await readFile(file, "utf8");
    assert.match(skill, /name: pasa-manage/);
    assert.match(skill, /--append-system-prompt/);
    assert.match(skill, /"op":"schedule"/);
    assert.doesNotMatch(skill, /PRIVATE_|一次性引导/);
    await manage(app, "unknown", "试试未知操作。", /管理操作失败/, true);
  });
  await withHost(t, cwd, async app => {
    assert.equal((await app.api("state")).bootstrap, true);
    await manage(app, "finish", "以后叫小弦，先这样。", /指令已更新/);
    assert.equal((await app.api("state")).bootstrap, false);
  });
});
