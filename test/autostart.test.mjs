import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Autostart, launchProfile } from "../packages/cli/dist/autostart.js";
import { profile } from "./fixtures.mjs";

const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));
const read = file => readFileSync(file, "utf8");

function fixture(t, platform) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pasa-login-")));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const configHome = join(home, "private config");
  const cwd = join(home, "测试 & <files> 100% $USER");
  const target = {
    home, configHome, cwd, platform, systemd: true,
    node: join(home, "node bin/node"), profile: join(cwd, 'user "a".json'),
    path: "/first dir:/second/bin:.:relative:/first dir",
  };
  const dir = platform === "darwin" ? join(home, "Library/LaunchAgents") : join(configHome, "systemd/user");
  const open = (file = "db.settings.json") => new Autostart(file, target);
  return { target, dir, open, item: () => join(dir, readdirSync(dir).find(f => /\.(service|plist)$/.test(f))) };
}

test("CLI entry and package entry resolve the same absolute profile for unattended launch", () => {
  const path = "my profile.json";
  assert.deepEqual(launchProfile([path]), { web: false, profile: resolve(path) });
  assert.deepEqual(launchProfile(["--web", path]), { web: true, profile: resolve(path) });
  assert.equal(launchProfile([]).profile, fileURLToPath(new URL("../examples/codex.json", import.meta.url)));
});

test("a Web port override accepts 0, keeps the profile and rejects malformed or duplicate options", () => {
  const file = "my profile.json";
  const defaults = launchProfile(["--web"]);
  assert.deepEqual(launchProfile(["--web", "--port", "0"]), { ...defaults, port: 0 });
  assert.deepEqual(launchProfile(["--web", file, "--port", "65535"]), { web: true, profile: resolve(file), port: 65535 });
  assert.deepEqual(launchProfile(["--web", "--port", "4000", file]), { web: true, profile: resolve(file), port: 4000 });
  assert.deepEqual(launchProfile(["--web", "--demo"]), launchProfile(["--demo"]));
  for (const invalid of ["", "-1", "1.2", "1e2", "65536", "localhost:3000"]) {
    assert.throws(() => launchProfile(["--web", "--port", invalid]), /--port/);
  }
  assert.throws(() => launchProfile(["--port", "0"]), /--port/);
  assert.throws(() => launchProfile(["--web", "--port"]), /--port/);
  assert.throws(() => launchProfile(["--web", "--port", "0", "--port", "1"]), /--port/);
});

test("login items retain fixed CLI ports and never register an explicitly random port", t => {
  for (const platform of ["linux", "darwin"]) {
    const { target, open, dir, item } = fixture(t, platform);
    target.port = 0;
    assert.equal(open().snapshot().reason, "temporary");
    assert.throws(() => open().set(true));
    assert.equal(existsSync(dir), false);
    target.port = 4321;
    const login = open();
    login.set(true);
    assert.ok(read(item()).includes(platform === "linux" ? '"--port" "4321"' : "<string>--port</string><string>4321</string>"));
    login.set(false);
  }
});

test("protected login items preserve the binding and password-file reference without persisting credentials", t => {
  for (const platform of ["linux", "darwin"]) {
    const { target, open, item } = fixture(t, platform);
    const path = join(target.home, "secret & config.txt");
    const secret = "fictional-sample-passphrase";
    writeFileSync(path, secret + "\n");
    const profile = launchProfile(["--web", target.profile, "--host", "0.0.0.0", "--password-file", path,
      "--origin", "https://example.org:9443", "--port", "9070"]);
    const fileMode = new Autostart("db.settings.json", { ...target, ...profile });
    const local = open();
    local.set(true);
    assert.equal(fileMode.snapshot().reason, "conflict");
    assert.throws(() => fileMode.set(true));
    local.set(false);
    assert.equal(fileMode.set(true).enabled, true);
    const text = read(item());
    assert.ok(!text.includes(secret));
    assert.doesNotMatch(text, /PASA_WEB_PASSWORD/);
    for (const expected of ["--password-file", "--origin", "https://example.org:9443", "--host", "0.0.0.0", "--port", "9070",
      platform === "darwin" ? path.replace("&", "&amp;") : path]) assert.ok(text.includes(expected));
    assert.equal(local.snapshot().reason, "conflict");
    for (const changed of [{ passwordFile: path + ".new" }, { host: "127.0.0.1" }, { origin: "https://example.org" }]) {
      const other = new Autostart("db.settings.json", { ...target, ...profile, ...changed });
      assert.equal(other.snapshot().reason, "conflict");
      assert.throws(() => other.set(false));
    }
    assert.equal(read(item()), text);
    assert.equal(fileMode.set(false).enabled, false);
  }
});

test("temporary passwords and missing secrets cannot replace, remove or register a login command", t => {
  for (const platform of ["linux", "darwin"]) {
    const { target, open, item } = fixture(t, platform);
    const local = open();
    local.set(true);
    const original = read(item());
    for (const launch of [
      new Autostart("db.settings.json", target, true),
      ...[{ password: true }, { host: "0.0.0.0" }, { origin: "https://example.org" }].map(flags =>
        new Autostart("db.settings.json", { ...target, ...flags })),
    ]) {
      assert.equal(launch.snapshot().reason, "password");
      assert.throws(() => launch.set(true));
      assert.throws(() => launch.set(false));
      assert.equal(read(item()), original);
    }
    local.set(false);
  }
});

test("occupied Web ports suggest a remedy and --port 0 overrides the profile without changing it", { timeout: 15_000 }, async t => {
  const { target: { home: cwd } } = fixture(t, process.platform);
  const env = { HOME: cwd, XDG_CONFIG_HOME: cwd, XDG_RUNTIME_DIR: cwd, PATH: "/usr/bin:/bin" };
  const server = createServer();
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const file = join(cwd, "profile.json");
  const config = JSON.stringify(profile("assistant", "core", "store-sqlite", "executor-local",
    "runtime-fake-echo", { id: "channel-web", config: { port } }));
  writeFileSync(file, config);
  const args = [entry, "--web", file];
  const conflict = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 6000 });
  assert.equal(conflict.status, 1, conflict.stderr);
  assert.ok(conflict.stderr.includes(`Port ${port} is in use`), conflict.stderr);
  assert.match(conflict.stderr, /--port 0/);
  assert.match(conflict.stderr, /已占用/);
  const child = spawn(process.execPath, [...args, "--port", "0"], { cwd, env, signal: t.signal });
  const done = once(child, "exit");
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const output = createInterface({ input: child.stdout });
  const { value } = await output[Symbol.asyncIterator]().next();
  assert.match(value, /^Pasa · http:\/\/127\.0\.0\.1:\d+$/);
  const url = value.split(" ").at(-1);
  assert.notEqual(Number(new URL(url).port), port);
  const state = await (await fetch(url + "/api/state")).json();
  assert.equal(state.runtime, "fake-echo");
  assert.equal(state.autostart.supported, false);
  assert.equal(read(file), config);
  child.kill("SIGTERM");
  assert.equal((await done)[0], 0);
});

test("a simulated npm installation uses its own stable entry and default template", async t => {
  const { target, item } = fixture(t, "darwin");
  const root = join(target.home, "prefix/lib/node_modules/pasa-cli");
  const dist = join(root, "packages/cli/dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  const file = join(dist, "autostart.js");
  copyFileSync(join(dirname(entry), "autostart.js"), file);
  const installed = await import(pathToFileURL(file).href);
  target.profile = installed.launchProfile(["--web"]).profile;
  assert.equal(target.profile, join(root, "examples/codex.json"));
  new installed.Autostart("profile.settings.json", target).set(true);
  const contents = read(item());
  assert.ok(contents.includes(join(dist, "chat.js")));
  assert.ok(contents.includes(target.profile));
  assert.ok(!contents.includes(entry));
});

test("LaunchAgent is opt-in, per persistent profile, repeatable, private and reversible", t => {
  const { target, dir, open, item } = fixture(t, "darwin");
  const login = open();
  assert.deepEqual(login.snapshot(), { platform: "launchd", supported: true, enabled: false });
  login.set(false);
  assert.equal(existsSync(dir), false);
  assert.equal(login.set(true).enabled, true);
  const file = item();
  const text = read(file);
  assert.match(text, /&amp; &lt;files&gt;/);
  assert.ok(text.includes("<string>" + entry + "</string>"));
  assert.ok(text.includes(target.node));
  assert.ok(text.includes(dirname(target.node) + ":/first dir:/second/bin:/usr/bin:/bin"));
  assert.match(text, /<key>RunAtLoad<\/key><true\/>/);
  assert.doesNotMatch(text, /KeepAlive|\.resume-web|:relative/);
  if (process.platform === "darwin") execFileSync("plutil", ["-lint", file]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const original = statSync(file).ino;
  const reloaded = open(resolve(target.cwd, "db.settings.json"));
  assert.equal(reloaded.snapshot().enabled, true);
  reloaded.set(true);
  assert.equal(statSync(file).ino, original);
  assert.equal(readdirSync(dir).length, 1);
  const sibling = open("other.settings.json");
  sibling.set(true);
  assert.equal(readdirSync(dir).length, 2);
  writeFileSync(join(dir, "unrelated.plist"), "another app");
  assert.equal(reloaded.set(false).enabled, false);
  assert.equal(existsSync(file), false);
  assert.equal(sibling.snapshot().enabled, true);
  assert.equal(read(join(dir, "unrelated.plist")), "another app");
});

test("systemd uses a user unit and a single relative default.target.wants link without spawning commands", t => {
  const { open, dir, item, target } = fixture(t, "linux");
  const login = open();
  assert.equal(login.snapshot().enabled, false);
  assert.equal(existsSync(dir), false);
  login.set(true);
  const file = item();
  const link = join(dir, "default.target.wants", basename(file));
  assert.equal(readlinkSync(link), "../" + basename(file));
  const text = read(file);
  assert.ok(text.includes("WorkingDirectory=" + target.cwd.replace("%", "%%") + "\n"));
  assert.ok(text.includes('ExecStart="' + target.node + '" "' + entry + '" "--web" "'));
  assert.ok(text.includes(String.raw`100%% $$USER/user \"a\".json"`));
  assert.doesNotMatch(text, /Restart=|User=|\/bin\/sh|:relative/);
  assert.equal(open().set(true).enabled, true);
  assert.equal(readdirSync(dirname(link)).length, 1);
  unlinkSync(link);
  assert.equal(open().snapshot().enabled, false);
  login.set(true);
  assert.equal(readlinkSync(link), "../" + basename(file));
  login.set(false);
  assert.equal(existsSync(file), false);
  assert.equal(readdirSync(dirname(link)).length, 0);
});

test("systemd cleans up a disabled unit and can remove its item when the manager is unavailable", t => {
  const { open, item, dir, target } = fixture(t, "linux");
  const login = open();
  login.set(true);
  const file = item();
  unlinkSync(join(dir, "default.target.wants", basename(file)));
  assert.equal(login.set(false).enabled, false);
  assert.equal(existsSync(file), false);
  login.set(true);
  target.systemd = false;
  assert.equal(login.set(false).reason, "systemd");
  assert.equal(existsSync(file), false);
});

test("preserve edited, foreign and symbolic login items", t => {
  const { open, item, dir } = fixture(t, "linux");
  const login = open();
  login.set(true);
  const file = item();
  const link = join(dir, "default.target.wants", basename(file));
  unlinkSync(link);
  symlinkSync("../other.service", link);
  assert.equal(login.snapshot().reason, "conflict");
  assert.throws(() => login.set(false));
  assert.equal(readlinkSync(link), "../other.service");
  unlinkSync(link);
  const edited = read(file).replace("Pasa local service", "edited");
  writeFileSync(file, edited);
  assert.equal(login.snapshot().reason, "conflict");
  assert.throws(() => login.set(false));
  assert.throws(() => login.set(true));
  assert.equal(read(file), edited);
  unlinkSync(file);
  symlinkSync("../unrelated", file);
  assert.equal(login.snapshot().reason, "conflict");
  assert.throws(() => login.set(true));
  assert.equal(readlinkSync(file), "../unrelated");
});

test("temporary profiles, incompatible platforms and invalid paths do not create login items", t => {
  for (const platform of ["win32", "linux", "darwin"]) {
    const { open, target, dir } = fixture(t, platform);
    target.systemd = false;
    const login = platform === "darwin" ? open("") : open();
    assert.equal(login.snapshot().supported, false);
    assert.throws(() => login.set(true));
    assert.equal(existsSync(dir), false);
  }
  const { open, target, dir } = fixture(t, "linux");
  target.profile += "\nExecStart=/other";
  assert.throws(() => open().set(true));
  assert.equal(existsSync(dir), false);
});

test("isolated Web console saves only its own launch command and reads it back across restarts", {
  skip: !["linux", "darwin"].includes(process.platform), timeout: 15_000,
}, async t => {
  const { target, dir, item } = fixture(t, process.platform);
  const { home, configHome } = target;
  const runtime = join(home, "runtime");
  mkdirSync(join(runtime, "systemd"), { recursive: true });
  writeFileSync(join(runtime, "systemd/private"), "");
  const cwd = join(home, "local data");
  mkdirSync(cwd);
  const template = join(cwd, "fake web.json");
  writeFileSync(template, JSON.stringify(profile("assistant", "core", "store-sqlite", "executor-local",
    "runtime-fake-echo", { id: "channel-web", config: { port: 0 } })));
  // Never use the developer's home/config directories, terminal environment, real model or fixed console port.
  const env = { HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime, PATH: "/usr/bin:/bin", FAKE_TOKEN: "never-copy-this" };
  const wrapper = join(home, ".resume-web-test.mjs");
  writeFileSync(wrapper, `import { homedir } from "node:os";
if (homedir() !== ${JSON.stringify(home)}) throw new Error("Missing isolated home");
await import(${JSON.stringify(new URL("../packages/cli/dist/chat.js", import.meta.url).href)});`);
  async function start(script, file) {
    const child = spawn(process.execPath, [script, "--web", file], { cwd, env, signal: t.signal });
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk; });
    const done = once(child, "exit");
    async function stop() {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      assert.equal((await done)[0], 0, errors);
    }
    t.after(stop);
    const output = createInterface({ input: child.stdout });
    const { value } = await output[Symbol.asyncIterator]().next();
    assert.match(value, /^Pasa · http:\/\/127\.0\.0\.1:\d+$/, errors);
    const url = value.split(" ").at(-1);
    return {
      stop,
      read: async () => (await (await fetch(url + "/api/state")).json()).autostart,
      post: (body, origin = url, query = "") => fetch(url + "/api/autostart" + query, {
        method: "POST", headers: { "content-type": "application/json", ...(origin && { origin }) }, body: JSON.stringify(body),
      }),
    };
  }
  const first = await start(wrapper, basename(template));
  assert.equal((await first.read()).enabled, false);
  const enable = { enabled: true };
  for (const origin of ["", "null", "https://example.invalid"]) assert.equal((await first.post(enable, origin)).status, 403);
  assert.equal((await first.post(enable, undefined, "?arg=x")).status, 403);
  for (const invalid of [null, [], {}, true, { enabled: "false" }, { ...enable, entry: "/another" }]) {
    assert.equal((await first.post(invalid)).status, 400);
  }
  assert.equal(existsSync(dir), false);
  assert.equal((await (await first.post(enable)).json()).enabled, true);
  const file = item();
  const contents = read(file);
  for (const expected of [entry, template, cwd, process.execPath]) assert.ok(contents.includes(expected));
  assert.doesNotMatch(contents, /FAKE_TOKEN|never-copy-this|\.resume-web|XDG_RUNTIME_DIR/);
  await first.stop();
  const second = await start(entry, template);
  assert.equal((await second.read()).enabled, true);
  assert.equal((await (await second.post({ enabled: false })).json()).enabled, false);
  assert.equal(existsSync(file), false);
});
