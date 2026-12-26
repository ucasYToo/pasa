import assert from "node:assert/strict";
import { test } from "node:test";
import { findJumps, jumpEntries } from "../packages/channel-web/public/studio.js";

const pages = {
  chat: "主对话", roster: "团队管理", channels: "消息渠道", observation: "本地观察", service: "服务与账号",
  tasks: "任务中心", network: "网络", settings: "工作区与运行时", prompts: "启动 Prompt",
};
const jobs = [1, 11, 10, 5, 3].map(n => ({
  id: "j" + n, updatedAt: n, goal: "Review part " + n, workerId: n === 5 ? undefined : "reviewer", report: { text: "private-reply" },
}));
const current = { active: { workers: [{ id: "reviewer", name: "Editor", instructions: "private-instructions" }] } };
const entries = jumpEntries({ pages, symbols: {}, data: { jobs, messages: [{ text: "private-chat" }] }, current });
const routes = query => findJumps(entries, query).map(row => row.to);

test("quick search lists recent work first and resolves exact task numbers across the full history", () => {
  assert.deepEqual(findJumps(entries, "").filter(row => row.jobId).slice(0, 3).map(row => row.jobId), ["j11", "j10", "j5"]);
  assert.deepEqual(jobs.map(j => j.id), ["j1", "j11", "j10", "j5", "j3"]);
  for (const key of ["#1", "J1", " j1 "]) assert.deepEqual(routes(key), ["club/reviewer/j1"]);
  assert.deepEqual(routes("#5"), ["tasks/j5"]);
  assert.deepEqual(routes("#404"), []);
  assert.deepEqual(routes("Editor part 11"), ["club/reviewer/j11"]);
  assert.equal(routes("editor")[0], "club/reviewer");
  assert.deepEqual(routes("private-"), []);
});

test("common settings are reachable from English and Chinese queries", () => {
  for (const [target, queries] of Object.entries({
    service: ["autostart", "开机自启动"], network: ["remote access", "密码"], observation: ["codex", "采集"],
    channels: ["WeChat", "微信"], settings: ["推理强度", "debug"], "tasks/list": ["jobs", "运行记录"],
  })) for (const query of queries) assert.equal(routes(query)[0], target, query);
});
