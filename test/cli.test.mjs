import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { profile } from "./fixtures.mjs";

const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));

async function cli(t) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "pasa-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const command = join(cwd, "codex.mjs");
  await copyFile(new URL("./fixtures/codex.mjs", import.meta.url), command);
  await chmod(command, 0o700);
  const config = profile("assistant", "executor-local", "core", "store-sqlite", {
    id: "runtime-codex", config: { command },
  });
  await writeFile(join(cwd, "profile.json"), JSON.stringify(config));
  const args = [entry, "profile.json"];
  function run(...lines) {
    const result = spawnSync(process.execPath, args, {
      cwd, encoding: "utf8", input: lines.join("\n") + "\n", timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  return { args, cwd, run };
}

test("CLI prints one PA answer and durable receipts without streaming the control block", async (t) => {
  const { run } = await cli(t);
  const output = run("delegate two");
  assert.match(output, /^PA> I received both tasks\.\n任务 j1 已排队\n任务 j2 已排队\n/);
  assert.match(output, /PA> 核对结果：alpha\n任务 j1\n/);
  assert.match(output, /PA> 核对结果：beta\n任务 j2\n/);
  assert.equal(output.match(/^PA> /gm).length, 3);
  assert.doesNotMatch(output, /PASA_ACTIONS|goal|key|reviewed|workerResult|shadowReview|outcome/);
  const replay = run("/trace j2");
  assert.match(replay, /job.dispatch completed.*j1/);
  assert.match(replay, /job.dispatch completed.*j2/);
  assert.equal(replay.match(/shadow\.observe completed/g).length, 1);
  assert.equal(replay.match(/shadow\.review completed/g).length, 2);
  assert.equal(replay.match(/job\.report completed/g).length, 2);
  assert.equal(replay.match(/^Trace /gm).length, 1);
});

test("CLI accepts a second message while work is running and resumes after process death", { timeout: 10000 }, async (t) => {
  const { args, cwd, run } = await cli(t);
  const child = spawn(process.execPath, args, { cwd, signal: t.signal });
  const output = createInterface({ input: child.stdout });
  const lines = output[Symbol.asyncIterator]();
  child.stdin.write("/remember alias PINE42\n/job --key once hold\n");
  assert.match((await lines.next()).value, /alias/);
  assert.equal((await lines.next()).value, "PA> 我去安排。");
  assert.equal((await lines.next()).value, "任务 j1 已排队");
  child.stdin.write("still here\n");
  assert.equal((await lines.next()).value, "PA> <system-reminder>");
  assert.match((await lines.next()).value, /^【来自.*的CLI消息】$/);
  assert.match((await lines.next()).value, /当前最新任务编号：1.*从 2/);
  assert.match((await lines.next()).value, /^本轮可用 Worker.*"id":"default"/);
  assert.match((await lines.next()).value, /V2 jobs.*workerId/);
  assert.equal((await lines.next()).value, "</system-reminder>");
  assert.equal((await lines.next()).value, "<user-message>still here</user-message>");
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;

  const restored = run("/memory", "/resume j1");
  assert.match(restored, /\[j1\] interrupted/);
  assert.match(restored, /alias = PINE42/);
  assert.match(restored, /任务 j1 已重新排队/);
  assert.match(restored, /PA> 核对结果：.*原任务为\nhold\n任务 j1/);
  const duplicate = run("/job --key once hold");
  assert.match(duplicate.trim(), /没有重复安排。\n任务 j1 已记录/);
  assert.match(run("/show j1"), /原任务为\nhold/);
  const trace = run("/trace j1");
  assert.match(trace, /job.execute interrupted/);
  assert.match(trace, /job.resume completed/);
  assert.match(trace, /job.execute completed/);
  assert.match(trace, /delivery completed/);
  assert.doesNotMatch(trace, /PINE42|hold|still here/);
});

test("CLI exits with an interrupted job, cancels it on restart and persists forgotten memory", async (t) => {
  const { run } = await cli(t);
  assert.match(run("/remember language 中文", "/job hold", "/jobs", "/exit"), /\[j1\] running/);
  const output = run("/forget language", "/cancel j1");
  assert.match(output, /PA> .*停下来.*\n任务 j1/);
  const next = run("/memory", "/jobs");
  assert.match(next, /暂无记忆/);
  assert.match(next, /\[j1\] cancelled  hold/);
  assert.doesNotMatch(next, /已取消/);
});
