import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionServiceKey } from "@pasa/core";
import { workersPlugin } from "@pasa/executor-workers";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { conversationStoreKey, memoryStoreKey } from "@pasa/types";
import { management } from "../packages/cli/dist/management.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { plugin, profile } from "./fixtures.mjs";
import { launch, mockClaude, storedTraces } from "./web-host.mjs";
import { firstAssignment } from "../packages/channel-web/public/panels.js";

async function service(t) {
  const session = plugin("script", {
    provides: { [sessionServiceKey]: "1.1.0" },
    setup(ctx) { ctx.provide(sessionServiceKey, { runtimeId: "script" }); },
  });
  const existing = {
    id: "archive", name: "资料员", runtime: "inherit", cwd: "", instructions: "PRIVATE_ROLE", timeoutMs: 0,
  };
  const config = profile("script", { id: "store-sqlite", config: { path: ":memory:" } },
    { id: "executor-workers", config: { workers: [existing], defaultWorker: existing.id } });
  const kernel = new Kernel([session, sqliteStorePlugin, workersPlugin]);
  t.after(() => kernel.stop());
  const { activePlugins } = await kernel.start(config);
  const prefs = new Preferences(config, false);
  return {
    manager: () => management(kernel, prefs, activePlugins),
    setLegacy: value => kernel.get(conversationStoreKey).set("pasa:bootstrap", value),
    memory: kernel.get(memoryStoreKey), prefs, existing,
  };
}

test("legacy started resumes at welcome, unrelated saves and unsuccessful actions leave the question in place", async t => {
  const { manager, setLegacy, memory, prefs, existing } = await service(t);
  setLegacy("started");
  const m = manager();
  assert.equal(m.onboarding(), true);
  assert.equal(m.bootstrapStep(), "welcome");
  assert.match(m.greeting(), /资料员.*专属 Worker.*称呼.*喜欢/s);
  assert.doesNotMatch(m.greeting(), /PRIVATE_ROLE/);
  const note = m.execute({ op: "remember", key: "下次出差", value: "周二" });
  assert.doesNotMatch(note, /Worker|影子/);
  assert.equal(m.bootstrapStep(), "welcome");

  const next = m.execute({ op: "remember", key: "称呼", value: "阿树" });
  assert.match(next, /记住.*资料员.*Worker.*比如/s);
  assert.equal(memory.list().find(row => row.key === "称呼").value, "阿树");
  assert.equal(manager().bootstrapStep(), "worker");
  assert.throws(() => m.execute({ op: "worker", id: "bad id", name: "编辑", instructions: "", finish: true }));
  assert.equal(m.bootstrapStep(), "worker");
  assert.deepEqual(prefs.active.workers, [existing]);

  const shadow = m.execute({ op: "worker", id: "review", name: "审稿人", instructions: "指出逻辑问题" });
  assert.match(shadow, /审稿人.*影子.*工作日.*跳过/s);
  assert.equal(manager().bootstrapStep(), "shadow");
  assert.equal(manager().bootstrapWorkerId(), "review");
  assert.match(firstAssignment(prefs.active.workers.at(-1)), /审稿人.*后台任务/);
  assert.equal(prefs.active.defaultWorker, existing.id);
  assert.deepEqual(prefs.active.workers[0], existing);
  assert.match(m.execute({ op: "finish" }), /重新引导.*带我创建 Worker/);
  assert.equal(manager().bootstrapStep(), undefined);
  assert.equal(manager().bootstrapWorkerId(), undefined);
});

test("legacy done stays quiet, a requested guide changes only the step and never resets roles", async t => {
  const { manager, setLegacy, prefs } = await service(t);
  setLegacy("done");
  const m = manager();
  assert.equal(m.onboarding(), false);
  assert.equal(m.greeting(), "");
  assert.doesNotMatch(m.instructions(), /一次性引导/);
  const created = m.execute({ op: "worker", id: "design", name: "设计师", instructions: "看版式" });
  assert.doesNotMatch(created, /影子|跳过/);
  const previous = prefs.read();
  for (const bad of [{ step: "unknown" }, { step: "worker", finish: true }, { reset: true }]) {
    assert.throws(() => m.execute({ op: "guide", ...bad }), TypeError);
    assert.equal(m.bootstrapStep(), undefined);
  }
  assert.match(m.execute({ op: "guide", step: "worker" }), /资料员.*设计师.*专属 Worker/);
  assert.equal(manager().bootstrapStep(), "worker");
  assert.match(m.execute({ op: "guide" }), /称呼/);
  assert.equal(m.bootstrapStep(), "welcome");
  assert.deepEqual(prefs.read(), previous);
  const final = m.execute({ op: "prompt", role: "pa", text: "回答简洁", finish: true });
  assert.doesNotMatch(final, /专属 Worker|影子/);
  assert.equal(manager().onboarding(), false);
});

const script = String.raw`
const step = system.match(/一次性引导（(welcome|worker|shadow)）/)?.[1];
const ask = userText;
const block = action => "我听到了。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify(action) + "\n<<<END_PASA_ACTIONS>>>";
const manage = action => block({ manage: action });
let result = "UNEXPECTED_STEP";
if (input === "PRIVATE_CHECK") result = "文稿已检查";
else if (!step && input.includes('"workerResult":"文稿已检查"')) {
  result = JSON.stringify({ outcome: "done", text: "我检查完文稿了。" });
}
else if (step === "welcome" && ask === "先在后台检查这份文稿。") {
  result = block({ jobs: [{ key: "check", goal: "PRIVATE_CHECK" }] });
} else if (step === "welcome" && ask === "你叫小满，回复简短些。") {
  result = manage({ op: "prompt", role: "pa", text: "自称小满，简短些。" });
} else if (step === "worker" && ask === "帮我建个编辑，专门查错字。" && system.includes("自称小满")) {
  result = manage({ op: "worker", id: "proof", name: "编辑", instructions: "检查错别字" });
} else if (step === "shadow" && ask === "每个工作日九点轻松地汇总在办任务。") {
  result = manage({ op: "schedule", id: "daily", days: [1,2,3,4,5], time: "09:00", prompt: "轻松地汇总在办任务" });
} else if (!step && ask === "带我创建 Worker" && system.includes('"op":"guide"')) {
  result = manage({ op: "guide", step: "worker" });
} else if (step === "worker" && ask === "先跳过。") {
  result = manage({ op: "finish" });
} else if (!step && ask === "三加四？") {
  result = "七。";
}
`;

async function visit(t, cwd, run) {
  const app = await launch(cwd, t.signal);
  async function say(id, text, jobIds = []) {
    await app.api("messages", { id, text }, 202);
    const find = s => s.messages.find(m => m.role === "pa" && m.replyTo === id && m.status !== "pending");
    const message = find(await app.state(find));
    assert.equal(message.status, "sent", message.text);
    assert.deepEqual(message.jobIds ?? [], jobIds);
    assert.doesNotMatch(message.text, /UNEXPECTED_STEP|PASA_ACTIONS/);
    return message.text;
  }
  try { await run(app, say); } finally { await app.stop(); }
}

test("a suggested tone persists when the PA returns a preference and drafts on separate lines", async t => {
  const cwd = await mockClaude(t, String.raw`
import { writeFileSync, existsSync } from "node:fs";
const choice = { label: "轻松随意", text: "轻松随意一点就好。" };
const ask = userText;
let result = JSON.stringify({ note: "" });
if (system.includes("name: pasa-manage")) {
  if (ask === "打个招呼") result = '想用什么语气？\n<<<PASA_ACTIONS_V2>>>\n' +
    JSON.stringify({ suggestedReplies: [choice] }) + '\n<<<END_PASA_ACTIONS>>>';
  else if (ask === choice.text) result = [
    "好的。", "", "<<<PASA_ACTIONS_V2>>>",
    JSON.stringify({ manage: { op: "remember", key: "语气", value: "轻松随意" } }),
    JSON.stringify({ suggestedReplies: [{ label: "添加编辑", text: "帮我建个编辑。" }, { label: "跳过", text: "先跳过。" }] }),
    "<<<END_PASA_ACTIONS>>>",
  ].join("\n");
  else if (input.includes("【Pasa 启动事件】")) {
    if (input.includes('"语气":"轻松随意"')) writeFileSync("boot-" + session_id, "ok");
    result = "回来啦。";
  } else result = existsSync("boot-" + session_id) && !input.includes('"语气":"轻松随意"')
    ? "记得你喜欢轻松聊天。" : "UNEXPECTED_STEP";
}
`);
  await visit(t, cwd, async (app, say) => {
    await say("hello", "打个招呼");
    const draft = (await app.api("state")).messages.find(m => m.replyTo === "hello").suggestedReplies[0];
    assert.equal(draft.label, "轻松随意");
    const reply = await say("tone", draft.text);
    assert.match(reply, /记住.*Worker/s);
    assert.doesNotMatch(reply, /派发|幂等|PASA_ACTIONS/);
    await app.api("messages", { id: "tone", text: draft.text }, 202);
    const state = await app.api("state");
    assert.equal(state.bootstrapStep, "worker");
    assert.equal(state.jobs.length, 0);
    assert.equal(state.checks.length, 0);
    assert.deepEqual(state.messages.find(m => m.replyTo === "tone").suggestedReplies.map(r => r.label), ["添加编辑", "跳过"]);
    assert.equal(state.shadowInbox.byRole.user, 2);
    const traces = await app.api("traces");
    assert.equal(traces.filter(e => e.operation === "manage" && e.phase === "completed").length, 1);
    assert.ok(!traces.some(e => e.operation === "job.dispatch"));
  });
  await visit(t, cwd, async (app, say) => {
    const state = await app.api("state");
    assert.equal(state.bootstrapStep, "worker");
    assert.equal(state.memory.find(m => m.key === "语气").value, "轻松随意");
    assert.match(await say("verify", "你记得吗？"), /轻松聊天/);
  });
});

test("a normal job comes first, then PA walks from style through a Worker to Shadow across restarts", {
  timeout: 30_000,
}, async t => {
  const cwd = await mockClaude(t, script, { paPrompt: "PRIVATE_ORIGINAL" });
  await visit(t, cwd, async (app, say) => {
    const before = await app.api("settings");
    const welcome = await app.api("state");
    assert.equal(welcome.bootstrapStep, "welcome");
    assert.match(welcome.bootstrapGreeting, /通用助手.*专属 Worker.*称呼/s);
    const answer = await say("task", "先在后台检查这份文稿。", ["j1"]);
    assert.doesNotMatch(answer, /引导|称呼|Worker|影子/);
    const done = await app.state(s => s.jobs[0]?.deliveredAt);
    assert.equal(done.jobs[0].output, "文稿已检查");
    assert.equal(done.jobs[0].report.text, "我检查完文稿了。");
    assert.equal(done.bootstrapStep, "welcome");
    assert.deepEqual(await app.api("settings"), before);
    assert.match(await say("style", "你叫小满，回复简短些。"), /记住.*通用助手.*Worker/s);
    assert.equal((await app.api("settings")).active.paPrompt, "PRIVATE_ORIGINAL\n自称小满，简短些。");
  });
  await visit(t, cwd, async (app, say) => {
    assert.equal((await app.api("state")).bootstrapStep, "worker");
    assert.match(await say("worker", "帮我建个编辑，专门查错字。"), /编辑.*影子.*工作日/s);
    assert.equal((await app.api("state")).bootstrap, true);
  });
  await visit(t, cwd, async (app, say) => {
    assert.equal((await app.api("state")).bootstrapStep, "shadow");
    assert.equal((await app.api("state")).bootstrapWorkerId, "proof");
    assert.match(await say("shadow", "每个工作日九点轻松地汇总在办任务。"), /周一至周五 09:00/);
    assert.equal((await app.api("state")).bootstrap, false);
  });
  await visit(t, cwd, async (app, say) => {
    const done = await app.api("state");
    assert.equal(done.bootstrap, false);
    assert.equal(done.bootstrapStep, undefined);
    assert.equal(done.bootstrapGreeting, "");
    const before = await app.api("settings");
    assert.equal(before.active.schedules[0].prompt, "轻松地汇总在办任务");
    assert.match(await say("guide", "带我创建 Worker"), /通用助手.*编辑.*专属 Worker/);
    assert.match(await say("skip", "先跳过。"), /重新引导/);
    assert.equal(await say("quick", "三加四？"), "七。");
    assert.deepEqual(await app.api("settings"), before);
  });
  assert.doesNotMatch(JSON.stringify(storedTraces(cwd)), /小满|错字|轻松|PRIVATE_|PASA_ACTIONS/);
});
