import { execFileSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Assemble only the standalone CLI. All workspace packages stay private.
const root = fileURLToPath(new URL("../", import.meta.url));
const release = process.argv[2] === "--release";
const output = resolve(process.argv[release ? 3 : 2] ?? join(root, ".pasa/releases", release ? "public" : "."));
const manifest = path => JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
const { version, engines, license, description, keywords, repository, homepage, bugs, pasaReleaseNotes } = manifest(".");
const { dependencies } = manifest("packages/cli");
const entry = "packages/cli/dist/chat.js";
const temp = mkdtempSync(join(tmpdir(), "pasa-pack-"));
const stage = join(temp, "package");

function copy(source, target = source) {
  const file = join(root, source);
  if (!lstatSync(file).isFile()) throw new Error("Expected a regular file: " + source);
  mkdirSync(dirname(join(stage, target)), { recursive: true });
  copyFileSync(file, join(stage, target));
}

// Derive the runtime file list from sources. Dist can contain leftovers from
// past builds, local launchers, declaration files and source maps.
function compiled(source, target) {
  for (const file of readdirSync(join(root, source, "src"))) {
    if (!/^[a-z0-9-]+\.ts$/i.test(file)) continue;
    const script = "dist/" + file.replace(/\.ts$/, ".js");
    copy(join(source, script), join(target, script));
  }
}

const bundled = new Set();
function bundle(id, expected) {
  const dest = "node_modules/" + id;
  const internal = /^@pasa\/[a-z0-9-]+$/.test(id);
  const src = internal ? id.replace("@pasa/", "packages/") : dest;
  const meta = manifest(src);
  if (meta.name !== id || meta.version !== expected) throw new Error("Check installed dependency: " + id);
  if (bundled.has(id)) return;
  bundled.add(id);
  copy(src + "/package.json", dest + "/package.json");
  if (internal) {
    compiled(src, dest);
    if (id === "@pasa/channel-web") {
      const assets = ["index.html", "favicon.ico", "favicon.svg", "crew.png", "crew-plus.png", "crew-extra.png",
        "observatory.png", "observatory-mobile.png", "avatars.js", "app.js", "style.css",
        "login.html", "login.js", "login.css", "browser-id.js",
        "mesh-graph.js", "club-model.js", "club-local.js", "club-debug.js", "model-fields.js", "directory-picker.js", "i18n.js"];
      for (const module of ["admin", "channels", "club", "club-trace", "club-views", "crew", "memory",
        "pack", "panels", "prompts", "schedules", "webhooks", "shadow-chat", "studio"]) assets.push(module + ".js", module + ".css");
      for (const asset of assets) copy(src + "/public/" + asset, dest + "/public/" + asset);
    }
  } else if (id === "semver") {
    copy(src + "/LICENSE");
    copy(src + "/index.js");
    for (const dir of ["bin", "classes", "functions", "internal", "ranges"]) {
      for (const file of readdirSync(join(root, src, dir))) {
        if (/^[a-z0-9-]+\.js$/i.test(file)) copy(join(src, dir, file));
      }
    }
  } else if (id === "qrcode-generator") {
    // Only the ESM entry is used by channel-web.
    copy(src + "/dist/qrcode.mjs");
  } else throw new Error("Review files for new runtime dependency: " + id);
  for (const [child, pin] of Object.entries(meta.dependencies ?? {})) bundle(child, pin);
}

try {
  copy("LICENSE");
  copy("THIRD-PARTY-NOTICES.txt");
  copy("scripts/npm-readme.md", "README.md");
  compiled("packages/cli", "packages/cli");
  const main = readFileSync(join(stage, entry), "utf8");
  if (!main.startsWith("#!")) writeFileSync(join(stage, entry), "#!/usr/bin/env node\n" + main);
  for (const template of ["codex", "claude", "deepseek", "echo", "stream", "local", "team", "team-en", "demo", "pack"]) {
    copy("examples/" + template + ".json");
  }
  for (const [id, pin] of Object.entries(dependencies)) bundle(id, pin);
  writeFileSync(join(stage, "package.json"), JSON.stringify({
    name: "pasa-cli", version, engines, license, description, keywords, repository, homepage, bugs,
    type: "module", pasaDistribution: 1,
    ...(release ? { publishConfig: { access: "public" } } : { private: true }),
    ...(typeof pasaReleaseNotes === "string" && { pasaReleaseNotes }),
    bin: { pasa: entry }, dependencies, bundleDependencies: true,
  }, null, 2) + "\n");
  mkdirSync(output, { recursive: true });
  const result = execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", output], {
    cwd: stage, encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: temp, npm_config_globalconfig: join(temp, "global.npmrc") },
  });
  console.log(join(output, JSON.parse(result)[0].filename));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
