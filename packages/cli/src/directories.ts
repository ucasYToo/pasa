import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

/** Create only the named child in the directory the user is browsing. */
export async function createDirectory(parent: string, name: string) {
  const child = name.trim();
  if (!isAbsolute(parent) || parent.includes("\0") || !child || child === "." || child === ".." || /[/\\\x00-\x1f]/.test(child)) {
    throw new TypeError("请输入单个文件夹名称，不能包含路径分隔符。");
  }
  const path = join(parent, child);
  await mkdir(path, { mode: 0o700 });
  return { path };
}

/** Tilde refers to the account running Pasa. Relative paths use its launch directory. */
export function expandHome(path: string) {
  return path === "~" || path.startsWith("~/") || path.startsWith("~" + sep)
    ? resolve(homedir(), path.slice(2).replace(/^[/\\]+/, "")) : path;
}

// List one level of directories only. Never read file contents or run a shell.
export async function listDirectories(input: string) {
  if (input.includes("\0")) throw new TypeError("目录路径无效。");
  const path = resolve(expandHome(input));
  const parent = dirname(path);
  const children = await readdir(path, { withFileTypes: true });
  const entries: { name: string; path: string }[] = [];
  for (const child of children) {
    const full = join(path, child.name);
    if (!child.isDirectory() && !(child.isSymbolicLink() && await stat(full).then(s => s.isDirectory(), () => false))) continue;
    entries.push({ name: child.name, path: full });
  }
  const order = new Intl.Collator("zh-CN", { numeric: true });
  entries.sort((a, b) => order.compare(a.name, b.name));
  return { path, parent: parent === path ? null : parent, home: homedir(), launch: process.cwd(), entries };
}
