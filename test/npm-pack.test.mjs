import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { profile } from "./fixtures.mjs";

test("private npm archive installs offline without the checkout and serves the console", { timeout: 30_000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-install-"));
  const prefix = join(cwd, "local prefix");
  const opts = {
    cwd, env: { PATH: process.env.PATH, HOME: cwd, npm_config_globalconfig: join(cwd, "global.npmrc") },
    encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"],
  };
  const pack = fileURLToPath(new URL("../scripts/pack-local.mjs", import.meta.url));
  const root = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  let child;
  try {
    const archive = execFileSync(process.execPath, [pack, cwd], opts).trim();
    assert.equal(archive, join(cwd, "pasa-cli-" + root.version + ".tgz"));
    const files = execFileSync("tar", ["-tzf", archive], opts).trim().split("\n");
    for (const file of files) {
      assert.match(file, /^package\/(?:LICENSE$|THIRD-PARTY-NOTICES\.txt$|README\.md$|package\.json$|packages\/cli\/dist\/[\w-]+\.js$|examples\/[\w-]+\.json$|node_modules\/(?:@pasa\/|qrcode-generator\/|semver\/))/, file);
      assert.doesNotMatch(file, /\/\.|\.map$|\.ts$|\.sqlite|\.settings\.|\/(?:src|docs|test|@types)\//, file);
    }
    execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--global", "--prefix", prefix, archive], opts);
    const dir = join(prefix, "lib/node_modules/pasa-cli");
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.name, "pasa-cli");
    assert.equal(pkg.private, true);
    assert.equal(pkg.license, "MIT");
    for (const file of ["LICENSE", "THIRD-PARTY-NOTICES.txt"]) {
      assert.deepEqual(await readFile(join(dir, file)), await readFile(new URL("../" + file, import.meta.url)));
    }
    assert.equal(pkg.pasaDistribution, 1);
    assert.equal(pkg.pasaReleaseNotes, root.pasaReleaseNotes);
    assert.deepEqual(pkg.engines, root.engines);
    const bin = join(prefix, "bin/pasa");
    assert.equal(execFileSync(bin, ["--version"], opts).trim(), root.version);

    const config = profile("assistant", "core", "executor-local", "runtime-fake-echo",
      { id: "store-sqlite", config: { path: ":memory:" } }, { id: "channel-web", config: { port: 0 } });
    await writeFile(join(cwd, "offline.json"), JSON.stringify(config));
    child = spawn(bin, ["--web", "offline.json"], { cwd, env: opts.env, signal: t.signal });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    const lines = createInterface({ input: child.stdout });
    const { value } = await lines[Symbol.asyncIterator]().next();
    assert.match(value ?? "", /^Pasa · http:\/\/127\.0\.0\.1:\d+$/, stderr);
    const url = value.split(" ").at(-1);
    const state = await (await fetch(url + "/api/state")).json();
    assert.equal(state.runtime, "fake-echo");
    const html = await (await fetch(url)).text();
    assert.match(html, /Pasa Club/);
    const assets = new Set(Array.from(html.matchAll(/(?:href|src)="\/([\w-]+\.(?:css|js|ico|svg))"/g), m => m[1]));
    for (const asset of assets) {
      const response = await fetch(url + "/" + asset);
      assert.equal(response.status, 200, asset);
      if (asset.endsWith(".js")) {
        for (const match of (await response.text()).matchAll(/from "\.\/([\w-]+\.js)"/g)) assets.add(match[1]);
      } else if (asset.endsWith(".css")) {
        for (const match of (await response.text()).matchAll(/url\("\/([\w-]+\.png)"\)/g)) assets.add(match[1]);
      } else await response.arrayBuffer();
    }
    assert.ok(assets.has("channels.js"));
    assert.ok(assets.has("crew-extra.png"));
    assert.ok(assets.has("observatory.png") && assets.has("observatory-mobile.png"));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    await rm(cwd, { recursive: true, force: true });
  }
});
