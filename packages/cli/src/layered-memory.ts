import { closeSync, constants, lstatSync, openSync, opendirSync, readSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

type Match = { path: string; text: string };

// Only role-local Markdown. Check each component, including explicitly named raw sources.
function read(root: string, path: string) {
  if (!isAbsolute(root) || !/^(?:core\.md|(?:notes|raw)\/.+\.md)$/u.test(path)) return "";
  const parts = path.split("/");
  if (parts.some(name => !name || name.startsWith(".") || /[\\:\x00-\x1f]/.test(name))) return "";
  try {
    let file = resolve(root);
    for (const part of parts) {
      if (!lstatSync(file).isDirectory()) return "";
      file = join(file, part);
    }
    if (!lstatSync(file).isFile()) return "";
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const buffer = Buffer.allocUnsafe(32 * 1024);
      const n = readSync(fd, buffer);
      return buffer.toString("utf8", 0, n);
    } finally {
      closeSync(fd);
    }
  } catch {
    return ""; // Missing or inaccessible files are not evidence.
  }
}

export function readCore(root: string): string {
  return read(root, "core.md").slice(0, 4000);
}

// Bound directory work even for very large notebooks. Never enumerate raw/.
function* candidates(root: string) {
  yield "core.md";
  const dirs = ["notes"];
  let remaining = 256;
  while (dirs.length && remaining > 0) {
    const dir = dirs.pop()!;
    try {
      if (!isAbsolute(root) || !lstatSync(resolve(root)).isDirectory() || !lstatSync(join(root, dir)).isDirectory()) continue;
      const entries = opendirSync(join(root, dir));
      try {
        while (remaining > 0) {
          const entry = entries.readSync();
          if (!entry) break;
          remaining--;
          if (entry.name.startsWith(".")) continue;
          const path = dir + "/" + entry.name;
          if (entry.isDirectory()) dirs.push(path);
          if (entry.isFile() && entry.name.endsWith(".md")) yield path;
        }
      } finally {
        entries.closeSync();
      }
    } catch {
      // A missing notes folder does not invalidate other matches.
    }
  }
}

export function searchMemory(root: string, query: string): Match[] {
  const key = query.trim().replace(/^memory\//, "");
  if (!key) return [];
  const exact = key.includes("/") || key === "core.md";
  const term = key.toLowerCase();
  const matches: Match[] = [];
  for (const path of exact ? [key] : candidates(root)) {
    const content = read(root, path);
    if (!content.trim()) continue;
    const offset = exact ? 0 : content.toLowerCase().indexOf(term);
    if (offset < 0 && !path.toLowerCase().includes(term)) continue;
    const start = Math.max(0, offset - 200);
    matches.push({ path, text: content.slice(start, start + 1000) });
    if (matches.length === 3) break;
  }
  return matches;
}
