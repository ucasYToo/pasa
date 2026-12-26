import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const limit = 1024 * 1024;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// Check on every read. A file can be replaced with a symlink after authorization.
function readSource(workspace: string, file: string): string {
  const path = resolve(workspace, file);
  if (realpathSync(path) !== path) throw new Error("来源不能经过符号链接");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > limit) throw new Error("仅支持 1 MiB 以内的普通文件");
    const buffer = Buffer.alloc(info.size + 1);
    const length = readSync(fd, buffer);
    if (length !== info.size) throw new Error("文件正在变化，请稍后重试");
    if (buffer.subarray(0, length).includes(0)) throw new Error("不支持二进制文件");
    return new TextDecoder("utf8", { fatal: true }).decode(buffer.subarray(0, length));
  } finally {
    closeSync(fd);
  }
}

export function sourcePath(workspace: string, name: string): string {
  if (!name.trim() || isAbsolute(name)) throw new Error("请指定工作区相对路径");
  const file = relative(workspace, resolve(workspace, name));
  if (!file || file === ".." || file.startsWith(".." + sep) || isAbsolute(file)) {
    throw new Error("来源必须在授权工作区内");
  }
  return file;
}

// Persist fingerprints, counts and locations, never source text. Sorting means that
// moving a matching line elsewhere in the file does not by itself trigger an alert.
export function snapshot(workspace: string, file: string, keyword: string) {
  const text = readSource(workspace, file);
  const needle = keyword.toLowerCase();
  const matches: string[] = [];
  const locations: number[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.toLowerCase().includes(needle)) continue;
    matches.push(line.trim());
    if (locations.length < 3) locations.push(index + 1);
  }
  return {
    digest: hash(text),
    relevant: hash(matches.sort().join("\n")),
    count: matches.length,
    lines: locations.join("、") || "无",
  };
}

type Snapshot = ReturnType<typeof snapshot>;

export function research(before: Snapshot, after: Snapshot, keyword: string) {
  const important = before.relevant !== after.relevant;
  const trend = before.count === after.count
    ? `命中行仍为 ${after.count} 行`
    : `命中行从 ${before.count} 行变为 ${after.count} 行`;
  return {
    important,
    reason: important ? "命中行的内容或数量发生变化" : "文件更新，关键词相关内容未变",
    summary: `「${keyword}」相关内容${important ? "有变化" : "未变"}，${trend}。`,
    evidence: `SHA-256 前缀 ${before.digest.slice(0, 12)} → ${after.digest.slice(0, 12)}，命中行号（前 3 个）${before.lines} → ${after.lines}`,
  };
}
