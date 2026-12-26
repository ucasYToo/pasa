import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  memoryFileLimit, memoryScopeLimit,
  type MemoryFile, type MemoryFiles, type MemoryRevision, type MemoryScope, type MemoryStore,
} from "@pasa/types";
import { preferenceFile } from "./preferences-file.js";

function parse(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some(key => !["scope", "path", "content", "baseRevision", "restoreRevision"].includes(key))) {
    throw new TypeError("记忆文件格式不正确");
  }
  const { scope, path, content, baseRevision, restoreRevision } = input as Record<string, unknown>;
  if (typeof scope !== "string" || !/^(pa|shadow|worker:[A-Za-z0-9._-]+)$/.test(scope)) {
    throw new TypeError("记忆所属成员无效");
  }
  if (typeof path !== "string" || path.length > 120 || /[\\:\x00-\x1f]/.test(path)
      || path.split("/").some(part => !part || part.trim() !== part || part.startsWith("."))) {
    throw new TypeError("请输入 120 字符以内的相对文件名，例如 notes/MEMORY.md");
  }
  if (baseRevision !== undefined && (typeof baseRevision !== "number" || !Number.isSafeInteger(baseRevision) || baseRevision < 0)) {
    throw new TypeError("基础版本号无效");
  }
  if (restoreRevision !== undefined) {
    if (content !== undefined || typeof restoreRevision !== "number" || !Number.isSafeInteger(restoreRevision) || restoreRevision < 1) {
      throw new TypeError("请选择要恢复的历史版本，不要同时提交正文");
    }
  } else if (typeof content !== "string" || content.includes("\0") || content.length > memoryFileLimit) {
    throw new TypeError(`记忆正文应为不超过 ${memoryFileLimit} 字符的文本`);
  }
  return { scope: scope as MemoryScope, path: path.normalize("NFC"), content, baseRevision, restoreRevision };
}

type Document = MemoryFile & { history: MemoryRevision[] };
type Target = Pick<MemoryFile, "scope" | "path">;
type Pending = Target & Pick<MemoryFile, "revision" | "content"> & { before: string | null };
const key = (f: Target) => f.scope + "/" + f.path;
const archived = (path: string) => /^(notes|raw)\//i.test(path);
const changedError = () => new TypeError("文件已变更，请刷新后再保存");

function directory(parent: string, name: string, create = true) {
  const path = join(parent, name);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) {
    if (create) mkdirSync(path, { mode: 0o700 });
  } else if (!stat.isDirectory()) throw new TypeError("Expected a memory directory / 记忆目录无效");
  return path;
}

function read(file: string, bounded = false) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink > 1) throw new TypeError("Expected an ordinary file / 记忆文件不能是链接");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (bounded && fstatSync(fd).size > memoryFileLimit * 4) throw new TypeError("Memory file too large / 记忆文件过大");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(fd));
  } finally { closeSync(fd); }
}

function replace(file: string, text: string) {
  const tmp = join(dirname(file), ".write-" + randomUUID());
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

// The Markdown is authoritative. Keep revision snapshots separately so a file
// remains readable and the editor can still undo changes made outside Pasa.
function disk(database: string) {
  const base = resolve(database);
  const home = () => directory(dirname(base), basename(base) === "pasa.sqlite" && basename(dirname(base)) === ".pasa"
    ? "agents" : basename(base) + ".agents");
  const roleDirectory = (scope: MemoryScope) => {
    if (scope === "pa" || scope === "shadow") return directory(home(), scope);
    if (!/^worker:(?!\.{1,2}$)[\w.-]+$/.test(scope)) throw new TypeError("Invalid Worker / 无效的 Worker");
    return directory(directory(home(), "workers"), scope.slice(7));
  };
  const root = (scope: MemoryScope) => directory(roleDirectory(scope), "memory");
  function location(file: Target, create = false) {
    const { scope, path } = parse({ scope: file.scope, path: file.path, content: "" });
    const parts = path.split("/");
    const name = parts.pop()!;
    return join(parts.reduce((parent, part) => directory(parent, part, create), root(scope)), name);
  }
  const history = join(home(), ".history.json");
  const journal = join(home(), ".pending.json");
  const initial: Document[] = JSON.parse(read(history) ?? "[]");

  // History is committed last. Until then the undo record covers every role.
  // Only undo our own bytes, preserving any subsequent manual changes.
  function rollback(entries: Pending[]) {
    for (const entry of entries) {
      const file = location(entry);
      if (read(file, true) !== entry.content) continue;
      if (entry.before === null) rmSync(file);
      else replace(file, entry.before);
    }
    rmSync(journal);
  }
  const interrupted = read(journal);
  if (interrupted !== undefined) {
    const entries: Pending[] = JSON.parse(interrupted);
    const committed = entries.every(entry => initial.some(f =>
      key(f) === key(entry) && f.revision === entry.revision && f.content === entry.content));
    if (committed) rmSync(journal);
    else rollback(entries);
  }

  function publish(all: Map<string, Document>, changes: Document[]) {
    // A failed rollback must survive until startup recovery.
    if (lstatSync(journal, { throwIfNoEntry: false })) throw new Error("Restart to recover memory / 请重启以恢复记忆");
    const encoded = JSON.stringify([...all.values()]);
    if (!changes.length) return replace(history, encoded);
    const entries = changes.map(({ scope, path, revision, content, history }) => {
      const before = read(location({ scope, path }, true), true);
      if ((before ?? "") !== (history[0]?.content ?? "") || (revision === 1 && before !== undefined)) throw changedError();
      return { scope, path, revision, content, before: before ?? null };
    });
    replace(journal, JSON.stringify(entries));
    let written = 0;
    try {
      for (const entry of entries) {
        const file = location(entry);
        if ((read(file, true) ?? null) !== entry.before) throw changedError();
        replace(file, entry.content);
        written++;
      }
      replace(history, encoded);
    } catch (error) {
      rollback(entries.slice(0, written));
      throw error;
    }
    try { rmSync(journal); }
    catch { /* Already committed. Restart will finish cleaning up this journal. */ }
  }

  function find(scope: MemoryScope, known: string[], resident: boolean) {
    const names = new Set(known);
    // External Markdown is visible in the editor. An ordinary turn never walks
    // the topic or raw archives. Large sources are read only by excerpt search.
    function walk(dir: string, prefix = "") {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || /[\\:\x00-\x1f]/.test(entry.name) || entry.name.trim() !== entry.name) continue;
        const path = prefix + entry.name.normalize("NFC");
        if (path.length > 120 || (resident && archived(path + "/"))) continue;
        if (entry.isDirectory()) walk(join(dir, entry.name), path + "/");
        if (entry.isFile() && path.endsWith(".md") && lstatSync(join(dir, entry.name)).size <= memoryFileLimit * 4) names.add(path);
      }
    }
    walk(root(scope));
    return [...names];
  }
  return { initial, roleDirectory, find, publish, load: (file: Target) => read(location(file), true) };
}

function fileStore(io?: ReturnType<typeof disk>): MemoryFiles {
  let docs = new Map(io?.initial.map(f => [key(f), f]));
  function revision(scope: MemoryScope, path: string, content: string, restoredFrom: number | null = null): Document {
    const prior = docs.get(key({ scope, path }));
    const history = prior ? [{ revision: prior.revision, updatedAt: prior.updatedAt,
      content: prior.content, restoredFrom: prior.restoredFrom }, ...prior.history] : [];
    return { scope, path, content, restoredFrom, updatedAt: Date.now(), revision: (prior?.revision ?? 0) + 1, history };
  }
  function sync(scope: MemoryScope, paths: readonly string[], exact = true) {
    if (!io) return;
    let updated: Map<string, Document> | undefined;
    for (const path of paths) {
      const text = io.load({ scope, path });
      const id = key({ scope, path });
      const prior = docs.get(id);
      if (text === undefined && !prior) continue;
      const content = text ?? "";
      if (prior?.content === content) continue;
      if (content.length > memoryFileLimit || content.includes("\0")) {
        if (!exact && !prior) continue;
        throw new TypeError("Check the size and encoding of " + path + " / 请检查记忆文件大小和编码");
      }
      updated ??= new Map(docs);
      updated.set(id, revision(scope, path, content));
    }
    if (updated) {
      io.publish(updated, []);
      docs = updated;
    }
  }
  function refresh(scope: MemoryScope, resident = false) {
    const visible = (f: Document) => f.scope === scope && (!resident || !archived(f.path));
    if (io) {
      const known = [...docs.values()].filter(visible).map(f => f.path);
      sync(scope, io.find(scope, known, resident), false);
    }
    return [...docs.values()].filter(visible).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }

  function save(edits: ReturnType<typeof parse>[], batch: boolean) {
    const next = new Map<string, Document>();
    const scopes = new Set(edits.map(e => e.scope));
    const before = docs;
    for (const scope of scopes) {
      // Single editor writes may follow manually added resident files. A daily
      // batch already took a snapshot and must only revisit its named targets.
      if (!batch && !archived(edits[0]!.path)) refresh(scope, true);
      sync(scope, edits.filter(e => e.scope === scope).map(e => e.path));
    }
    for (const edit of edits) {
      const { scope, path, baseRevision, restoreRevision } = edit;
      if (batch && (baseRevision === undefined || restoreRevision !== undefined || next.has(key(edit)))) {
        throw new TypeError("批量保存需要唯一的记忆文件、正文和基础版本");
      }
      const prior = docs.get(key(edit));
      if ((baseRevision ?? before.get(key(edit))?.revision ?? 0) !== (prior?.revision ?? 0)) throw changedError();
      const content = restoreRevision === undefined ? edit.content : [prior, ...(prior?.history ?? [])]
        .find(f => f?.revision === restoreRevision)?.content;
      if (typeof content !== "string") throw new TypeError("找不到指定的历史版本");
      next.set(key(edit), prior?.content === content && !restoreRevision ? prior : revision(scope, path, content, restoreRevision ?? null));
    }
    const result = new Map([...docs, ...next]);
    for (const scope of scopes) {
      let length = 0;
      for (const file of result.values()) if (file.scope === scope && !archived(file.path)) length += file.content.length;
      if (length > memoryScopeLimit) throw new TypeError("每个成员的常驻记忆正文总计不能超过 " + memoryScopeLimit + " 字符");
    }
    const changed = [...next.values()].filter(f => docs.get(key(f)) !== f);
    if (changed.length) io?.publish(result, changed);
    docs = result;
  }
  return {
    get(scope, path) {
      const target = parse({ scope, path, content: "" });
      sync(scope, [target.path]);
      const found = docs.get(key(target));
      if (!found) return undefined;
      const { history: _, ...file } = found;
      return file;
    },
    current(scope, view) {
      return refresh(scope, view === "resident").map(({ history: _, ...file }) => file);
    },
    list: scope => structuredClone(refresh(scope)),
    save: input => save([parse(input)], false),
    saveBatch: changes => save(changes.map(parse), true),
  };
}

export function localMemory(path: string): MemoryStore {
  if (path === ":memory:") {
    const values = new Map<string, { key: string; value: string; updatedAt: number }>();
    return {
      files: fileStore(),
      list: () => [...values.values()].sort((a, b) => a.key.localeCompare(b.key)),
      set(key, value) { values.set(key, { key, value, updatedAt: Date.now() }); },
      forget: key => values.delete(key),
    };
  }
  const io = disk(path);
  return { ...preferenceFile(io.roleDirectory("pa")), files: fileStore(io), roleDirectory: io.roleDirectory };
}
