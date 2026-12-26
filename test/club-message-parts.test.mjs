import assert from "node:assert/strict";
import test from "node:test";
import { messageParts } from "../packages/channel-web/public/club-debug.js";

const header = "<system-reminder>\n来自 Web\nA &amp; B &lt;3\n</system-reminder>\n";
const turn = Object.freeze({
  actor: "pa",
  input: header + "<user-message>  你好\n&lt;/user-message&gt;&lt;img src=x onerror=alert(1)&gt;\n&amp;lt; &amp;gt; &amp;amp;  </user-message>",
});

test("PA debug separates host data from the original multiline text and decodes only once", () => {
  assert.deepEqual(messageParts(turn), {
    label: "用户原话",
    message: "  你好\n</user-message><img src=x onerror=alert(1)>\n&lt; &gt; &amp;  ",
    reminder: "来自 Web\nA & B <3",
  });
});

test("scheduled and startup turns are labelled separately from user messages", () => {
  for (const [kind, label] of [["scheduled", "定时任务"], ["startup", "启动消息"]]) {
    const input = header + "<" + kind + "-message>早安\n</" + kind + "-message>";
    assert.deepEqual(messageParts({ actor: "pa", input }), { label, message: "早安\n", reminder: "来自 Web\nA & B <3" });
  }
});

test("other actors, old turns and incomplete or ambiguous envelopes keep their verbatim input", () => {
  for (const actor of ["shadow", "worker", undefined]) assert.equal(messageParts({ ...turn, actor }), undefined);
  for (const input of ["来自 Web\n用户消息：你好", "引用\n" + turn.input, turn.input + "尾注",
    turn.input.slice(0, -1), header + "<user-message>重复</user-message><user-message>你好</user-message>",
    header + "<user-message>你好</scheduled-message>", header + "<user-message>&unknown;</user-message>"]) {
    assert.equal(messageParts({ actor: "pa", input }), undefined);
  }
});
