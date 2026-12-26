import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Updates } from "../packages/cli/dist/updates.js";
import { profile } from "./fixtures.mjs";
import { mockClaude } from "./web-host.mjs";

test("source trees never install public lookalikes or run registry checks", async () => {
  const updates = new Updates(new Map(), new AbortController().signal);
  assert.equal(updates.snapshot().enabled, false);
  assert.match(await updates.command("check"), /源码/);
  await assert.rejects(updates.request({ action: "install", version: "latest" }), /完整版本/);
  await assert.rejects(updates.request({ action: "mode", mode: "auto", registry: "other" }), TypeError);
});

test("npm upgrade checks once, rejects swapped builds, installs in the background and boots the new version", {
  timeout: 50_000, skip: process.platform === "win32",
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-upgrade-"));
  const prefix = join(cwd, "local install");
  const env = { PATH: process.env.PATH, HOME: cwd, npm_config_globalconfig: join(cwd, "empty.npmrc") };
  const exec = (bin, args) => execFileSync(bin, args, { cwd, env, encoding: "utf8", timeout: 15_000 }).trim();
  const pack = fileURLToPath(new URL("../scripts/pack-local.mjs", import.meta.url));
  const bin = join(prefix, "bin/pasa");
  let child, meta, body, requests = 0;
  const server = createServer((req, res) => {
    if (req.url === "/pasa-cli/latest") {
      requests++;
      res.end(JSON.stringify(meta));
    } else if (req.url === "/pasa.tgz") res.end(body);
    else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const registry = "http://127.0.0.1:" + server.address().port;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, "exit");
    child.kill("SIGTERM");
    await done;
  }
  t.after(async () => {
    await stop();
    server.closeAllConnections();
    server.close();
    await rm(cwd, { recursive: true, force: true });
  });
  const archive = exec(process.execPath, [pack, cwd]);
  exec("npm", ["install", "--offline", "--ignore-scripts", "--global", "--prefix", prefix, archive]);
  exec("tar", ["-xzf", archive]);
  const path = join(cwd, "package/package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  assert.equal(pkg.name, "pasa-cli");
  const modules = join(prefix, "lib/node_modules");
  const installedDir = join(modules, "pasa-cli");
  assert.equal(await realpath(bin), await realpath(join(installedDir, pkg.bin.pasa)));
  // Even a global installation must not infer a registry from npm or the package name.
  exec(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { pathToFileURL } from "node:url";
    let requests = 0;
    globalThis.fetch = () => { requests++; throw Error("Unexpected network access"); };
    const { Updates } = await import(pathToFileURL(process.argv[1]));
    const updates = new Updates(new Map(), new AbortController().signal);
    assert.equal(updates.snapshot().enabled, false);
    assert.match(await updates.command("check"), /PASA_UPDATE_REGISTRY/);
    assert.equal(requests, 0);
  `, join(installedDir, "packages/cli/dist/updates.js")]);
  const original = pkg.version;
  const version = (Number(original.split(".")[0]) + 1) + ".0.0";
  const next = { ...pkg, version, pasaReleaseNotes: "支持新的阅读清单" };
  await writeFile(path, JSON.stringify(next));
  const index = join(cwd, "package/node_modules/@pasa/channel-web/public/index.html");
  await writeFile(index, (await readFile(index, "utf8")) + "<!-- new release -->");
  exec("tar", ["-czf", "next.tgz", "package"]);
  const release = await readFile(join(cwd, "next.tgz"));
  const pin = bytes => "sha512-" + createHash("sha512").update(bytes).digest("base64");
  meta = { ...next, dist: { tarball: registry + "/pasa.tgz", integrity: pin(release) } };
  body = release;
  const config = profile("assistant", "core", "executor-local", "runtime-fake-echo",
    { id: "store-sqlite", config: { path: "state.sqlite" } }, { id: "channel-web", config: { port: 0 } });
  await writeFile(join(cwd, "offline.json"), JSON.stringify(config));
  let url;
  async function start() {
    child = spawn(bin, ["--web", "offline.json"], { cwd, env: { ...env, PASA_UPDATE_REGISTRY: registry }, signal: t.signal });
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk; });
    const line = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
    assert.match(line.value ?? "", /^Pasa · http:\/\/127\.0\.0\.1:\d+$/, errors);
    url = line.value.split(" ").at(-1);
  }
  async function api(action, status = 200) {
    const response = await fetch(url + (action ? "/api/updates" : "/api/state"), action ? {
      method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(action),
    } : {});
    const value = await response.json();
    assert.equal(response.status, status, value.error);
    return action ? value : value.updates;
  }
  async function until(ready) {
    for (let i = 0; i < 200; ++i) {
      const state = await api();
      if (ready(state)) return state;
      if (state.error && !state.busy) assert.fail(state.error);
      await delay(75);
    }
    assert.fail("Timed out waiting for the installed distribution");
  }

  await start();
  assert.equal((await api()).mode, "notify");
  assert.equal((await until(s => s.available === version && !s.busy)).notes, next.pasaReleaseNotes);
  assert.equal(requests, 1);
  const first = await (await fetch(url + "/api/state")).json();
  assert.ok(first.shadowTurns.some(turn => turn.header.includes("发现新版本")));
  assert.equal(exec(bin, ["--version"]), original);
  await api({ action: "install", version: "100.0.1" }, 400);
  meta.dist.integrity = pin(Buffer.from("replaced"));
  assert.match((await api({ action: "install", version })).error, /改变/);
  meta.dist.integrity = pin(release);
  await api({ action: "check" });
  body = Buffer.from("corrupt");
  assert.match((await api({ action: "install", version })).error, /校验/);
  assert.equal(exec(bin, ["--version"]), original);
  body = release;
  await api({ action: "check" });
  await api({ action: "mode", mode: "off" });
  await stop();

  // Reach the same update service through an actual PA turn in the installed CLI.
  const simulated = await mockClaude(t, String.raw`
    const accepts = system.includes('{"op":"update"') && system.includes('"mode":"off"')
      && input.includes("以后帮我自动安装稳定版") && get("--tools") === "";
    const result = accepts ? '好的。\n<<<PASA_ACTIONS_V2>>>\n{"manage":{"op":"update","action":"mode","mode":"auto"}}\n<<<END_PASA_ACTIONS>>>' : "[quiet]";
  `);
  await writeFile(join(cwd, "offline.json"), await readFile(join(simulated, "profile.json")));
  await start();
  assert.equal((await api()).mode, "off");
  const request = await fetch(url + "/api/messages", {
    method: "POST", headers: { origin: url, "content-type": "application/json" },
    body: JSON.stringify({ id: "enable-auto", text: "以后帮我自动安装稳定版" }),
  });
  assert.equal(request.status, 202);
  await until(s => s.mode === "auto");
  const installed = await until(s => s.installed === version && !s.busy);
  assert.equal(installed.version, original);
  const replies = (await (await fetch(url + "/api/state")).json()).messages
    .filter(m => m.role === "pa" && m.replyTo === "enable-auto");
  assert.ok(replies.some(m => m.text.includes("调整 Pasa 的更新方式")));
  assert.ok(replies.some(m => m.text.includes("自动安装") && m.kind === "reminder"));
  assert.equal(new Set(replies.map(r => r.traceId)).size, 1);
  assert.doesNotMatch(await (await fetch(url)).text(), /<!-- new release -->/);
  assert.equal(exec(bin, ["--version"]), version);
  const previous = join(modules, ".pasa-backup-" + original);
  assert.equal(exec(process.execPath, [join(previous, pkg.bin.pasa), "--version"]), original);
  await stop();
  await start();
  const live = await api();
  assert.equal(live.version, version);
  assert.match(await (await fetch(url)).text(), /<!-- new release -->/);
  assert.equal(live.installed, undefined);
  assert.equal(live.mode, "auto");
  assert.equal((await api({ action: "check" })).available, undefined);
  await stop();
  await rename(installedDir, join(modules, ".pasa-saved"));
  await rename(previous, installedDir);
  assert.equal(exec(bin, ["--version"]), original);
});
