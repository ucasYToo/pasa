import assert from "node:assert/strict";
import { test } from "node:test";

// The browser defaults to English. No real profile, network or model is needed.
globalThis.window = { addEventListener() {} };
const { dailyMemoryEditor, dailyMemoryPatch, memoryReviewPanel } = await import("../packages/channel-web/public/memory.js");
const { workerMemoryToggle } = await import("../packages/channel-web/public/crew.js");
const { dayNotesLabel } = await import("../packages/channel-web/public/club-views.js");
const { shadowRows } = await import("../packages/channel-web/public/shadow-chat.js");
const { errorText } = await import("../packages/channel-web/public/i18n.js");
delete globalThis.window;

function ui() {
  const nodes = {};
  function el(tag, cls, ...parts) {
    return nodes[cls || tag] = {
      parts,
      setAttribute(k, v) { this[k] = v; },
      append(...parts) { this.parts.push(...parts); },
      replaceChildren(...parts) { this.parts = parts; },
      get text() { return this.parts.map(p => p.text ?? p).join(" "); },
    };
  }
  return {
    nodes, el, div: (cls, ...parts) => el("div", cls, ...parts), icon: name => name,
    hint: text => text, badge: text => text, link: (path, label) => label + "#" + path,
    button(cls, handler, ...parts) {
      const node = el("button", cls, ...parts);
      node.onclick = handler;
      return node;
    },
  };
}

test("each ordinary Worker can opt out and back in, public searches never participate", () => {
  const view = ui();
  const member = { id: "maple" };
  workerMemoryToggle(view, member);
  const first = view.nodes.input;
  assert.equal(first.name, "memoryReview");
  assert.equal(first.checked, true);
  assert.equal(first.disabled, false);
  first.checked = false;
  first.onchange();
  assert.equal(member.memoryReview, false);
  workerMemoryToggle(view, { id: "ash" });
  assert.equal(view.nodes.input.checked, true);
  workerMemoryToggle(view, member);
  assert.equal(view.nodes.input.checked, false);
  view.nodes.input.checked = true;
  view.nodes.input.onchange();
  assert.equal(member.memoryReview, true);
  workerMemoryToggle(view, { webSearch: true, memoryReview: true });
  assert.equal(view.nodes.input.disabled, true);
  assert.equal(view.nodes.input.checked, false);
});

test("manual reviews require saved settings and a live runtime, block duplicates and follow state updates", async () => {
  const view = ui();
  const pending = Promise.withResolvers();
  const calls = [];
  let refreshed = 0;
  const panel = memoryReviewPanel({ ...view, refresh: () => refreshed++,
    postSettings(...args) { calls.push(args); return pending.promise; } });
  const button = view.nodes.secondary;
  assert.match(button.text, /Review now/);
  assert.match(panel.text, /today’s notes intact.*scheduled review still runs/);
  panel.update(undefined, false, true);
  assert.equal(button.disabled, true);
  await button.onclick();
  panel.update(undefined, true, false);
  assert.match(panel.text, /Save or discard/);
  await button.onclick();
  assert.equal(calls.length, 0);
  panel.update(undefined, false, false);
  const first = button.onclick();
  assert.equal(button.disabled, true);
  await button.onclick();
  const started = { traceId: "test/1", status: "running", reviewed: 0, failed: 0 };
  pending.resolve(started);
  await first;
  assert.deepEqual(calls, [["/api/memory/review", {}]]);
  assert.equal(refreshed, 1);
  assert.equal(button.disabled, true);
  assert.match(panel.text, /Reviewing/);
  panel.update(started, true, false);
  assert.match(panel.text, /Reviewing.*Save or discard/);
  const partial = { ...started, status: "partial", reviewed: 2, failed: 1 };
  panel.update(partial, false, false);
  assert.equal(button.disabled, false);
  assert.match(panel.text, /Partially failed.*reviewed 2.*Failed 1/);
  assert.match(panel.text, /#pa\/trace\/test%2F1.*#shadow-agent\/trace\/test%2F1/);
  panel.update({ ...partial, status: "failed" }, false, false);
  assert.match(panel.text, /Review failed/);
  panel.update({ ...started, status: "completed", reviewed: 3 }, false, false);
  assert.match(panel.text, /Review complete.*reviewed 3/);
  assert.doesNotMatch(panel.text, /#pa\/trace/);
});

test("a fast review finishing before the POST response stays complete and a rejected retry is visible", async () => {
  const view = ui();
  const first = Promise.withResolvers();
  const denied = errorText("当前运行时不支持立即整理");
  let request = 0;
  const panel = memoryReviewPanel({ ...view, refresh() {}, async postSettings() {
    if (++request === 1) return first.promise;
    throw new Error(denied);
  } });
  panel.update(undefined, false, false);
  const result = { traceId: "spring", status: "completed", reviewed: 1, failed: 0 };
  const run = view.nodes.secondary.onclick();
  panel.update(result, false, false);
  first.resolve({ ...result, status: "running" });
  await run;
  assert.match(panel.text, /Review complete/);
  await view.nodes.secondary.onclick();
  assert.match(panel.text, /does not support manual/);
  assert.equal(view.nodes.secondary.disabled, false);
});

test("review settings keep the active time separate from edits and save only changed fields", () => {
  const active = { dailyMemory: { time: "06:15", prompt: "保留编号" } };
  const edits = structuredClone(active);
  const fields = {};
  let updates = 0;
  const el = (tag, cls, ...parts) => {
    if (tag === "input" || tag === "textarea") return fields[tag] = {};
    return parts.join(" ");
  };
  const render = simulated => dailyMemoryEditor({
    simulated,
    edits, current: { active }, el, div: (...args) => el("div", ...args),
    heading: (...args) => args.join(" "), settingsNote: (...args) => args.join(" "),
    hint: text => text, icon: id => id, link: id => "#" + id, updateFooter: () => updates++,
  }).join(" ");
  assert.match(render(true), /06:15.*Simulated runtimes skip/);
  const sections = render(false);
  assert.match(sections, /06:15.*host.*#memory/);
  assert.match(sections, /Changes apply on save.*offline.*4,000.*default rules.*Worker/);
  const { input, textarea } = fields;
  assert.equal(input.type, "time");
  assert.equal(input.required, true);
  assert.equal(input.value, "06:15");
  assert.equal(textarea.value, "保留编号");
  assert.equal(textarea.maxLength, 4000);
  const patch = () => dailyMemoryPatch(edits.dailyMemory, active.dailyMemory);
  assert.equal(patch(), undefined);
  input.value = "00:00";
  input.oninput();
  assert.deepEqual(patch(), { time: "00:00" });
  textarea.value = "";
  textarea.oninput();
  assert.deepEqual(patch(), { time: "00:00", prompt: "" });
  input.value = "06:15";
  input.oninput();
  assert.deepEqual(patch(), { prompt: "" });
  assert.equal(updates, 3);
  assert.deepEqual(active.dailyMemory, { time: "06:15", prompt: "保留编号" });
});

test("Worker day labels follow the host clock and never guess a missing time", () => {
  assert.equal(dayNotesLabel(1, "06:15"), "1 entry · New day at 06:15 (host time)");
  assert.equal(dayNotesLabel(7, "00:00"), "7 entries · New day at 00:00 (host time)");
  assert.equal(dayNotesLabel(0), "0 entries");
});

test("Shadow localizes daily review headers without translating user messages or model output", () => {
  const daily = { kind: "daily", status: "completed", header: "Worker 日结 · maple",
    input: "整理 2 条当天笔记", output: "核对并整理交班记忆", at: 1, finishedAt: 2 };
  const rows = shadowRows({ jobs: [], messages: [], shadowTurns: [
    daily,
    { ...daily, kind: "heartbeat", at: 3, finishedAt: 4 },
    { ...daily, header: "Pasa 日结 · Shadow", input: daily.output, at: 5, finishedAt: 6 },
  ] });
  assert.equal(rows[0].source, "Worker daily review · maple");
  assert.equal(rows[0].text, "Review 2 notes from today");
  assert.equal(rows[1].text, daily.output);
  assert.equal(rows[2].text, daily.input);
  assert.equal(rows[4].text, "Check and prepare the memory handoff");
  assert.match(errorText("请检查记忆整理设置"), /review settings/);
  assert.match(errorText("记忆整理时间须使用 24 小时制（HH:mm）"), /24-hour/);
  assert.match(errorText("记忆整理要求须为最多 4000 个字符的文本"), /4,000/);
});
