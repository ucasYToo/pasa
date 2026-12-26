import assert from "node:assert/strict";
import { mkdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { launch, mockClaude, storedTraces } from "./web-host.mjs";

test("the host creates a single new child directory without replacing an existing folder or file", async t => {
  const root = await realpath(await mockClaude(t, 'const result = "你好";'));
  const app = await launch(root, t.signal);
  try {
    const child = "新项目 & 样稿";
    const { path } = await app.api("directories", { path:root, name:child }, 201);
    assert.equal(path, join(root, child));
    assert.ok((await stat(path)).isDirectory());
    assert.ok((await app.api("directories")).entries.some(e => e.path === path));
    for (const name of [child, "profile.json"]) {
      assert.match((await app.api("directories", { path:root, name }, 409)).error, /同名/);
    }
    for (const name of ["", " ", "..", ".", "a/b", "a\\b", "../outside", "/absolute", "a\0b"]) {
      await app.api("directories", { path, name }, 400);
    }
    await app.api("directories", { path:"relative", name:"a" }, 400);
    await app.api("directories", { path:join(root,"missing"), name:"a" }, 400);
    assert.equal((await app.api("state")).jobs.length, 0);
  } finally { await app.stop(); }
});

const mock = String.raw`
const data = input.startsWith("{") ? JSON.parse(input) : {};
const observer = system.includes("影子 Shadow");
let result = "我上线了。";
if (observer) {
  result = data.workerResult ? JSON.stringify({ outcome:"done", text:"已核对" }) :
    data.request ? JSON.stringify({note:""}) : "[quiet]";
} else if (data.workerResult) {
  result = JSON.stringify({ outcome:"done", text:"已验证目录" });
} else if (userText.startsWith("/job --worker default ")) {
  const goal = userText.split(" ").at(-1);
  const task = { id:Number(input.match(/从 (\d+) 开始/)[1]), goal };
  if (goal === "偷换") task.cwd = "/tmp";
  result = goal === "澄清" ? "要检查哪组文件？" : "我来安排。\n<<<PASA_ACTIONS_V2>>>\n" + JSON.stringify({jobs:[task]}) + "\n<<<END_PASA_ACTIONS>>>";
} else if (input.includes("仓库检查")) {
  const repo = readFileSync("marker", "utf8");
  result = repo + (get("--resume") ? "-续接" : "-新会话");
}
if (input.includes("目录甲") || input.includes("目录乙")) throw Error("Unexpected host path in the prompt");
`;

test("one Worker works in two repositories and resumes both after a restart and default directory changes", { timeout: 25_000 }, async t => {
  const root = await realpath(await mockClaude(t, mock));
  const [a, b, next] = ["目录甲 & 测试", "目录乙 --new", "新默认"].map(name => join(root, name));
  for (const path of [a, b, next]) await mkdir(path);
  let app = await launch(root, t.signal);
  const command = (goal, mode = "--new") => "/job --worker default " + mode + " " + goal;
  const send = (id, text, workerCwd, status = 202) => app.api("messages", { id, text, workerCwd }, status);
  const waitJobs = count => app.state(s => s.jobs.length === count && s.jobs.every(j => j.deliveredAt) && !s.shadowInbox.active);
  let first;
  try {
    const settings = (await app.api("settings")).active;
    const memberDefault = join(root, "workers", "default");
    for (const [dir, marker] of [[a, "A"], [b, "B"], [memberDefault, "原默认"], [next, "新默认"]]) {
      await writeFile(join(dir, "marker"), marker);
    }
    for (const bad of ["", true, "相对目录", join(root, "missing"), join(a, "marker")]) {
      await send("bad", command("仓库检查"), bad, 400);
    }
    await send("bad", "普通消息", a, 400);
    await send("bad", command("续接", "--continue j1"), b, 400);
    await send("bad", "/job --worker default --runtime fake-stream --new 错误", b, 400);
    await send("skip", command("澄清"), a);
    await send("forged", command("偷换"), a);
    await app.state(s => s.messages.some(m => m.replyTo === "forged" && m.status === "failed"));
    assert.equal((await app.api("state")).jobs.length, 0);
    await send("a", command("仓库检查甲"), a);
    await send("a", command("仓库检查甲"), a);
    await send("b", command("仓库检查乙"), b);
    await send("default", command("仓库检查丙"));
    first = await waitJobs(3);
    assert.deepEqual(first.jobs.map(j => [j.cwd, j.output]), [
      [a, "A-新会话"], [b, "B-新会话"], [memberDefault, "原默认-新会话"],
    ]);
    assert.equal(new Set(first.jobs.map(j => j.sessionId)).size, 3);
    assert.equal((await app.api("settings")).active.workers[0].cwd, "");
    assert.doesNotMatch(JSON.stringify(first.messages), /目录甲|目录乙/);
    settings.pa.cwd = next;
    settings.workers[0].cwd = next;
    await app.api("settings", settings);
  } finally { await app.stop(); }
  app = await launch(root, t.signal);
  try {
    assert.ok((await app.api("state")).jobs.every(j => j.canContinue));
    for (const j of first.jobs) await send("next-" + j.id, command("仓库检查追加", "--continue " + j.id));
    await send("fresh", command("仓库检查新"));
    const { jobs } = await waitJobs(7);
    for (const old of first.jobs) {
      const j = jobs.find(item => item.continueFrom === old.id);
      assert.equal(j.sessionId, old.sessionId);
      assert.equal(j.cwd, old.cwd);
      assert.equal(j.output, old.output.replace("新会话", "续接"));
    }
    assert.equal(jobs.at(-1).cwd, next);
    assert.equal(jobs.at(-1).output, "新默认-新会话");
    await rename(b, join(root, "moved"));
    await send("lost", command("仓库检查追加", "--continue j2"));
    const blocked = await app.state(s => s.messages.some(m => m.replyTo === "lost" && m.status === "failed"));
    assert.equal(blocked.jobs.length, 7);
    assert.match(blocked.messages.find(m => m.replyTo === "lost").text, /工作目录/);
    await assert.rejects(stat(b), { code: "ENOENT" });
  } finally { await app.stop(); }
  assert.doesNotMatch(JSON.stringify(storedTraces(root)), /目录甲|目录乙/);
});
