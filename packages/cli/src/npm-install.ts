import { execFile } from "node:child_process";
import { readFileSync, realpathSync, renameSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { distributionName, download, type Candidate } from "./npm-source.js";

const exec = promisify(execFile);
const entry = "packages/cli/dist/chat.js";
const packagePath = join("lib", "node_modules", distributionName);
const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const distribution = manifest(root);
export const runningVersion: string = distribution.version;

function matches(dir: string, version: string) {
  const pkg = manifest(dir);
  return pkg.name === distributionName && pkg.pasaDistribution === 1 && pkg.version === version &&
    typeof pkg.bin?.pasa === "string" && pkg.bin.pasa.replace(/^\.\//, "") === entry;
}

// Only replace the standalone distribution behind this exact global executable.
// Never infer a package to install from the current directory or npm search.
export function installationProblem() {
  if (!matches(root, runningVersion)) return "当前从源码运行。自动升级仅适用于 npm 全局安装的 Pasa，不会改写开发目录。";
  const prefix = resolve(root, "../../..");
  try {
    if (join(prefix, packagePath) === root &&
        realpathSync(join(prefix, "bin/pasa")) === join(root, entry)) return;
  } catch { /* A linked workspace or local install does not own the global executable. */ }
  return "请使用 npm 全局安装的 Pasa，目前支持 macOS 和 Linux。";
}

export async function install(registry: string, candidate: Candidate, signal: AbortSignal) {
  const reason = installationProblem();
  if (reason) throw new TypeError(reason);
  const modules = resolve(root, "..");
  const work = await mkdtemp(join(modules, ".pasa-stage-"));
  try {
    const file = join(work, "release.tgz");
    await download(registry, candidate, file, signal);
    // Installation is offline: no dependency resolution against other registries,
    // no user npm configuration, lifecycle scripts, credentials or elevated privileges.
    const options = {
      cwd: work, signal, timeout: 60_000, encoding: "utf8" as const,
      env: { PATH: process.env.PATH, HOME: work, npm_config_globalconfig: join(work, "global.npmrc") },
    };
    await exec("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
      "--global", "--prefix", work, file], options);
    const next = join(work, packagePath);
    if (!matches(next, candidate.version)) throw new TypeError("安装包与检查到的 Pasa 版本不一致，已保留当前版本。");
    const result = await exec(process.execPath, [join(next, entry), "--version"], options);
    if (result.stdout.trim() !== candidate.version) throw new TypeError("新版启动验证失败，已保留当前版本。");
    signal.throwIfAborted();
    if (!matches(root, runningVersion)) throw new TypeError("安装目录已被其他进程更新，请重新启动 Pasa。");

    // Keep the old tree intact. All paths share a filesystem and the stable
    // npm bin symlink continues to point at the same relative entry.
    const previous = join(modules, ".pasa-backup-" + runningVersion);
    renameSync(root, previous);
    try {
      renameSync(next, root);
    } catch (error) {
      renameSync(previous, root);
      throw error;
    }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
