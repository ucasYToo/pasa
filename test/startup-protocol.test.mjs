import assert from "node:assert/strict";
import { test } from "node:test";
import { memorySkill, recordedObservation, roleGuide } from "@pasa/core";
import { MessageHeaders, messageEnvelope, notification } from "../packages/core/dist/messages.js";
import { assistantInstructions, parseReply } from "../packages/core/dist/reply.js";

const pa = roleGuide("pa");
const shadow = roleGuide("shadow");
const parse = finalAnswer => parseReply([{ type: "completed", finalAnswer }], "guide");

test("PA examples use the actual incoming envelope and decode as independent final replies", () => {
  const headers = new MessageHeaders({ latestId: () => 3 }, {});
  const input = messageEnvelope({ kind: "user", channel: "Web", sender: "小林" },
    [headers.forPA("来自小林的Web消息")], "上次读书会的报告统计到哪天？");
  assert.ok(pa.includes(input));
  const blocks = pa.match(/^[^\n]+\n<<<PASA_ACTIONS_V2>>>\n[^\n]+\n<<<END_PASA_ACTIONS>>>$/gm);
  assert.equal(blocks.length, 6);
  assert.equal(pa.split("<<<PASA_ACTIONS_V2>>>").length - 1, blocks.length);
  const replies = blocks.map(parse);
  for (const { text } of replies) {
    assert.ok(text.trim());
    assert.doesNotMatch(text, /[{}]|PASA_ACTIONS/);
  }
  const [consult, work, resume, suggestions, settings, route] = replies;
  assert.match(consult.shadow.question, /j3/);
  assert.equal(consult.jobs.length, 0);
  assert.equal(work.jobs[0].id, "j4");
  assert.equal(work.jobs[0].workerId, "editor");
  assert.equal(resume.jobs[0].id, "j5");
  assert.equal(resume.jobs[0].continueFrom, work.jobs[0].id);
  assert.equal(resume.jobs[0].etaMinutes, 2);
  assert.equal(suggestions.suggestedReplies.length, 1);
  assert.equal(suggestions.jobs.length, 0);
  assert.deepEqual(settings.manage, { op: "status" });
  assert.deepEqual(route.recipients, ["im-leaf", "im-river"]);
  const quiet = pa.match(/“(\[quiet\][^”]+)”/)[1];
  assert.equal(notification(parse(quiet).text).quiet, true);
});

test("one PA protocol covers the workspace and fallback without granting actions in chat-only mode", () => {
  assert.ok(assistantInstructions("OWNER", true).includes(pa));
  const combined = pa + assistantInstructions("OWNER", true, true);
  assert.equal(combined.split("<<<PASA_ACTIONS_V2>>>").length - 1, 6);
  assert.match(combined, /OWNER/);
  assert.doesNotMatch(pa, /name: pasa-manage|一次性引导|影子 Shadow/);
  for (const loaded of [false, true]) {
    const disabled = assistantInstructions("OWNER", false, loaded);
    assert.match(disabled, /OWNER[\s\S]*只允许对话/);
    assert.doesNotMatch(disabled, /PASA_ACTIONS|workerId|continueFrom|pasa-manage/);
  }
  assert.match(pa, /workerResult.*shadowReview.*outcome/);
  assert.match(memorySkill, /notes\/facts\.md.*notes\/todos\.md/);
  assert.match(memorySkill, /notes\/observations\.md/);
});

test("Shadow guide covers passive and important turns without inheriting PA actions", () => {
  assert.doesNotMatch(shadow, /PASA_ACTIONS|pasa-manage|recipients/);
  for (const word of ["platformSettings", "privateNotes", "workerResult", "snapshot", "evidence", "[!important]", "[quiet]", "[note]"]) {
    assert.ok(shadow.includes(word), word);
  }
  const output = shadow.match(/\{"note":"[^"]*"\}/)[0];
  const input = JSON.stringify({ header: "用户消息同步", request: "你好" });
  assert.deepEqual(recordedObservation({ actor: "shadow", input, output, status: "completed" }),
    { header: "用户消息同步", input: "你好", quiet: true });
});
