import { checkWebhooks } from "./webhook-smoke.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const release = process.argv[2] === "--release";
if (process.argv.length > (release ? 4 : 2)) throw new Error("Usage: npm run check:release -- [--release [output]]");
const json = path => JSON.parse(readFileSync(join(root, path), "utf8"));
const { version, engines, description, keywords } = json("package.json");
const { dependencies } = json("packages/cli/package.json");
const temp = mkdtempSync(join(tmpdir(), "pasa-release-"));
const prefix = join(temp, "offline install");
const app = join(prefix, "lib/node_modules/pasa-cli");
const bin = join(prefix, "bin/pasa");
const env = {
  PATH: process.env.PATH, HOME: temp, TMPDIR: temp, npm_config_offline: "true",
  npm_config_globalconfig: join(temp, "global.npmrc"), npm_config_userconfig: join(temp, "user.npmrc"),
};
function run(file, args, options = {}) {
  return execFileSync(file, args, {
    cwd: temp, env, encoding: "utf8", timeout: 60_000, maxBuffer: 32 * 1024 * 1024,
    stdio: ["pipe", "pipe", "inherit"], ...options,
  }).trim();
}

// Inspect the actual npm archive independently of the staging directory. Never
// extract to disk or run its code until every entry has passed the allowlist.
function checkArchive(archive) {
  const tar = (...args) => run("tar", args);
  const files = tar("-tzf", archive).split("\n");
  const inventory = new Set(files);
  assert.equal(inventory.size, files.length, "Duplicate tar entry");
  const entries = tar("-tvzf", archive).split("\n");
  assert.ok(entries.length === files.length && entries.every(row => row.startsWith("-")), "Expected regular files only");
  const plugins = new Set([...Object.keys(dependencies), "@pasa/testkit", "@pasa/runtime-process", "qrcode-generator"]);
  for (const id of plugins) assert.ok(inventory.has("package/node_modules/" + id + "/package.json"), "Missing " + id);
  const examples = ["codex", "claude", "deepseek", "echo", "stream", "local", "team", "team-en", "demo", "pack"].map(name => "package/examples/" + name + ".json");
  for (const example of examples) assert.ok(inventory.has(example), "Missing " + example);
  assert.ok(inventory.has("package/node_modules/qrcode-generator/dist/qrcode.mjs"));
  const assets = new Set();
  const documents = new Map([["LICENSE", "LICENSE"], ["THIRD-PARTY-NOTICES.txt", "THIRD-PARTY-NOTICES.txt"],
    ["README.md", "scripts/npm-readme.md"], ["node_modules/semver/LICENSE", "node_modules/semver/LICENSE"]]);
  for (const [path, original] of documents) {
    assert.ok(inventory.has("package/" + path), "Missing " + path);
    assert.equal(tar("-xOzf", archive, "package/" + path), readFileSync(join(root, original), "utf8").trim());
  }
  for (const file of files) {
    assert.doesNotMatch(file, /\/\.|\.(?:sqlite|db|map|pem|key|env|log|ts)\b|\/(?:src|test|docs|credentials|secrets|private)[./]/i);
    if (file === "package/package.json" || examples.includes(file) || documents.has(file.slice("package/".length))) continue;
    if (/^package\/node_modules\/semver\/(?:LICENSE|package\.json|index\.js|(?:bin|classes|functions|internal|ranges)\/[\w-]+\.js)$/.test(file)) continue;
    if (/^package\/node_modules\/qrcode-generator\/(?:package\.json|dist\/qrcode\.mjs)$/.test(file)) continue;
    const module = /^package\/(?:node_modules\/@pasa\/([\w-]+)|packages\/cli)\/(?:package\.json|dist\/([\w-]+)\.js)$/.exec(file);
    if (module && (!module[1] || plugins.has("@pasa/" + module[1]))) {
      if (module[2]) assert.ok(existsSync(join(root, "packages", module[1] ?? "cli", "src", module[2] + ".ts")), file);
      continue;
    }
    const asset = /^package\/node_modules\/@pasa\/channel-web\/public\/((?:index|login)\.html|favicon\.(?:ico|svg)|(?:crew(?:-plus|-extra)?|observatory(?:-mobile)?)\.png|[\w-]+\.(?:css|js))$/.exec(file);
    assert.ok(asset, "Unexpected tar entry: " + file);
    assets.add(asset[1]);
  }
  const manifest = JSON.parse(tar("-xOzf", archive, "package/package.json"));
  assert.equal(manifest.name, "pasa-cli");
  assert.equal(manifest.version, version);
  assert.equal(manifest.license, "MIT");
  assert.equal(manifest.description, description);
  assert.deepEqual(manifest.keywords, keywords);
  assert.equal(manifest.private, release ? undefined : true);
  assert.deepEqual(manifest.publishConfig, release ? { access: "public" } : undefined);
  assert.equal(manifest.pasaDistribution, 1);
  assert.equal(manifest.bin?.pasa, "packages/cli/dist/chat.js");
  assert.deepEqual(manifest.engines, engines);
  assert.deepEqual(manifest.dependencies, dependencies);
  assert.equal(manifest.scripts, undefined);
  const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:npm_|gh[pousr]_|sk-)[\w-]{24,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\/(?:Users|home)\/[^\s/]+\//;
  assert.ok(!sensitive.test(tar("-xOzf", archive)), "Possible credential or personal home path in archive");
  console.log("Archive OK · %s · %d files", version, files.length);
  return assets;
}

async function checkHub() {
  const child = spawn(bin, ["hub", "--port", "0"], {
    cwd: temp, env, stdio: ["ignore", "pipe", "inherit"], timeout: 15000, killSignal: "SIGKILL",
  });
  const exited = once(child, "exit");
  try {
    const [line] = await Promise.race([
      once(createInterface({ input: child.stdout }), "line"),
      exited.then(() => { throw new Error("Mesh hub exited before startup"); }),
    ]);
    const address = /^Pasa Hub · (127\.0\.0\.1:\d+)$/.exec(line)?.[1];
    assert.ok(address, "Expected a loopback hub");
    // Never print this credential, even if the assertion fails.
    assert.ok(/^pasahub1\.[\w-]+$/.test(run(bin, ["hub", "code", address])), "Expected a hub join code");
    console.log("Mesh hub OK · local registry and join code");
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
}

async function checkWeb(assets) {
  const child = spawn(bin, ["--demo"], {
    cwd: temp, env, stdio: ["ignore", "pipe", "inherit"], timeout: 30_000, killSignal: "SIGKILL",
  });
  const exited = once(child, "exit");
  try {
    const lines = createInterface({ input: child.stdout });
    const [line] = await Promise.race([
      once(lines, "line"), exited.then(() => { throw new Error("Web exited before startup"); }),
    ]);
    const url = /^Pasa · (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)?.[1];
    assert.ok(url, "Expected a loopback console");
    const get = async path => {
      const response = await fetch(url + path, { signal: AbortSignal.timeout(5000), redirect: "error" });
      assert.equal(response.status, 200, path);
      return response;
    };
    const state = async () => (await get("/api/state")).json();
    assert.equal((await state()).runtime, "fake-echo");
    assert.deepEqual((await state()).observation.map(({ runtime, enabled, supported }) => [runtime, enabled, supported]),
      [["claude", false, false], ["codex", false, false], ["deepseek", false, false]]);
    assert.equal((await (await get("/api/settings")).json()).preview, true);
    for (const [id, text] of [["intro", "Hello"], ["dispatch", "/job Count items: tea, juice, water"], ["zh", "/job 清点物品：苹果、橘子、葡萄"]]) {
      const reply = await fetch(url + "/api/messages", { method: "POST", signal: AbortSignal.timeout(5000),
        headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ id, text }) });
      assert.equal(reply.status, 202);
    }
    let snapshot = await state();
    for (let i = 0; i < 100 && snapshot.messages.filter(m => m.kind === "report").length < 2; i++) {
      await delay(50);
      snapshot = await state();
    }
    assert.equal(snapshot.jobs.length, 2);
    assert.ok(snapshot.jobs.every(j => j.status === "succeeded"));
    const replies = snapshot.messages.filter(m => m.role !== "user");
    assert.ok(replies.every(m => m.role === "pa" && m.status === "sent"));
    const output = replies.map(m => m.text).join("\n");
    assert.match(output, /offline preview/);
    assert.match(output, /Demo complete.*3 items/);
    assert.match(output, /演示完成.*3 项/);
    assert.doesNotMatch(output, /system-reminder|PASA_ACTIONS|workerResult/);
    const types = { html: "text/html", css: "text/css", js: "text/javascript", png: "image/png", svg: "image/svg+xml", ico: "image/x-icon" };
    const required = new Set(["index.html", "login.html", "mesh-graph.js"]);
    for (const file of required) {
      assert.ok(assets.has(file), "Missing asset: " + file);
      const response = await get(file === "index.html" ? "/" : "/" + file);
      const ext = file.split(".").pop();
      assert.equal(response.headers.get("content-type")?.split(";")[0], types[ext], file);
      const body = Buffer.from(await response.arrayBuffer());
      assert.ok(body.length && body.equals(readFileSync(join(root, "packages/channel-web/public", file))), file);
      if (ext === "png") assert.equal(body.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      if (ext === "css") {
        for (const m of body.toString().matchAll(/url\("\/([\w-]+\.png)"\)/g)) required.add(m[1]);
      }
      if (ext === "html" || ext === "js") {
        const text = body.toString();
        if (file === "index.html") {
          assert.match(text, /Pasa Club/);
          assert.match(text, /id="language"/);
        }
        if (file === "login.html") assert.match(text, /type="password"/);
        for (const m of text.matchAll(/(?:href="\/|src="\/|from "\.\/)([\w-]+\.(?:css|js|ico|svg))"/g)) required.add(m[1]);
      }
    }
    assert.deepEqual(required, assets, "Orphaned or missing Web assets");
    for (const name of ["app.js", "style.css", "favicon.svg", "favicon.ico", "i18n.js"]) {
      assert.ok(required.has(name), "Missing Web reference: " + name);
    }
    run(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      globalThis.window = {};
      for (const [saved, expected] of [[null, "en"], ["zh", "zh"], ["en", "en"]]) {
        globalThis.localStorage = { getItem: () => saved };
        const i18n = await import("./node_modules/@pasa/channel-web/public/i18n.js?" + saved);
        assert.equal(i18n.t("zh", "en"), expected);
      }
      const pack = JSON.parse(process.argv[1]);
      const storage = { "pasa.language": "fr", "pasa.languagePacks": JSON.stringify([pack]) };
      globalThis.localStorage = { getItem: key => storage[key] };
      const fr = await import("./node_modules/@pasa/channel-web/public/i18n.js?fr");
      assert.equal(fr.locale, "fr");
      assert.equal(fr.t("设置", "Settings"), "Réglages");
      assert.equal(fr.errorText("找不到任务 j17"), "Tâche j17 introuvable.");
    `, JSON.stringify(json("examples/languages/fr.json"))], { cwd: app });
    console.log("Web OK · fake-echo · %d assets · bilingual demo and avatar resources", required.size);
    const port = new URL(url).port;
    assert.notEqual(port, "4173");
    assert.match(run(bin, ["stop", "--port", port]), /Pasa stopped/);
    assert.equal((await exited)[0], 0);
    console.log("Stop OK · isolated demo exited cleanly");
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
}

async function checkLogin() {
  const password = randomUUID();
  const child = spawn(bin, ["--web", "--demo"], {
    cwd: temp, env: { ...env, PASA_WEB_PASSWORD: password },
    stdio: ["ignore", "pipe", "inherit"], timeout: 15_000, killSignal: "SIGKILL",
  });
  const exited = once(child, "exit");
  try {
    const { value } = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
    const url = /^Pasa · (http:\/\/127\.0\.0\.1:\d+)$/.exec(value)?.[1];
    assert.ok(url);
    const call = (path, options) => fetch(url + path, { signal: AbortSignal.timeout(5000), redirect: "error", ...options });
    assert.match(await (await call("/")).text(), /type="password"/);
    assert.equal((await call("/api/state")).status, 401);
    const headers = { origin: url, "content-type": "application/json" };
    const login = await call("/api/login", { method: "POST", headers, body: JSON.stringify({ password }) });
    assert.equal(login.status, 200);
    headers.cookie = login.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("/api/state", { headers })).status, 200);
    assert.equal((await call("/api/logout", { method: "POST", headers, body: "{}" })).status, 200);
    assert.equal((await call("/api/state", { headers })).status, 401);
    console.log("Console login OK · isolated demo · password required and session revoked");
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
}

try {
  const output = release && process.argv[3] ? resolve(process.argv[3]) : temp;
  const archive = run("npm", ["run", "--silent", release ? "pack:release" : "pack:local", "--", output], { cwd: root });
  assert.equal(archive, join(output, "pasa-cli-" + version + ".tgz"));
  const assets = checkArchive(archive);
  run("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--global", "--prefix", prefix, archive]);
  assert.equal(run(bin, ["--version"]), version);

  // Run only synthetic profiles. A future change to an example must not enable a live service here.
  const profile = (runtime, path, ...extra) => JSON.stringify({ schemaVersion: 1, plugins: [
    { id: "assistant" }, { id: "core" }, { id: "executor-local" }, { id: runtime },
    { id: "store-sqlite", config: { path } }, ...extra,
  ] });
  writeFileSync(join(temp, "cli.json"), profile("runtime-fake-stream", "smoke.sqlite"));
  assert.match(run(bin, ["cli.json"], { input: "/job release check\n" }), /\bj1\b/);
  assert.match(run(bin, ["cli.json"], { input: "/show j1\n" }), /stream: RELEASE CHECK/);
  console.log("Offline install and CLI OK · fake-stream · job j1 recovered");
  assert.match(run(bin, ["--help"]), /pasa --demo/);
  assert.match(run(bin, ["--help", "zh"]), /使用说明/);
  await checkHub();
  // Check the installed demo cannot start a configured account before running it.
  const demo = JSON.parse(profile("runtime-fake-echo", ":memory:", { id: "channel-web", config: { port: 0 } }));
  demo.plugins.find(item => item.id === "runtime-fake-echo").config = { demo: true };
  assert.deepEqual(JSON.parse(readFileSync(join(app, "examples/demo.json"), "utf8")), demo);
  await checkWeb(assets);
  await checkLogin();
  await checkWebhooks(bin);
  console.log("Installed Webhooks OK · signed CI, PA, Shadow, read-only Worker and persistent deduplication");
  if (output !== temp) console.log("Verified archive:", archive);
  console.log("Local release check passed. Nothing was published.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
