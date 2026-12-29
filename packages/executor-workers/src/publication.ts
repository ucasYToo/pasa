import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { meshCredential, meshSensitive, type Job } from "@pasa/types";

// The selector never joins a model-supplied path to the filesystem. Rebuild
// this small publication index on each request, including after a list/search.
const safeName = /^[\p{L}\p{M}\p{N}_ -][\p{L}\p{M}\p{N}_. -]{0,119}$/u;
const privateName = /(?:^|[ ._-])(?:env|ssh|git|npmrc|id_rsa|id_ed25519|private|secrets?|passwords?|passwd|tokens?|credentials?|auth|keys?|api[-_ ]?keys?|cookies?|sessions?|node_modules)(?:$|[ ._-])|密钥|私密|密码|令牌/i;

type Directory = { path: string; dev: number; ino: number };
function directory(path: string): Directory {
  const entry = lstatSync(path);
  if (!entry.isDirectory()) throw new Error("Not a publication directory");
  return { path, dev: entry.dev, ino: entry.ino };
}

function document(path: string, parents: readonly Directory[]) {
  let fd: number | undefined;
  try {
    const leaf = lstatSync(path);
    if (!leaf.isFile() || leaf.nlink !== 1 || leaf.size > 32 * 1024) return;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const valid = () => {
      const current = lstatSync(path);
      const file = fstatSync(fd!);
      return file.isFile() && file.nlink === 1 && current.isFile() && current.nlink === 1 &&
        file.dev === leaf.dev && file.ino === leaf.ino && current.dev === file.dev && current.ino === file.ino &&
        file.size === leaf.size && file.mtimeMs === leaf.mtimeMs && parents.every(parent => {
          const dir = directory(parent.path);
          return dir.dev === parent.dev && dir.ino === parent.ino;
        });
    };
    if (!valid()) return;
    const bytes = Buffer.alloc(leaf.size);
    if (readSync(fd, bytes) !== bytes.length || bytes.includes(0) || !valid()) return;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function publications(job: Job, cwd: string, managed: boolean, only?: string) {
  const entries = new Map<string, string>();
  const blocked = job.externalSource?.kind === "webhook" ? meshSensitive : meshCredential;
  if ((!only || only === "memory/notes/mesh.md") && job.externalContext && !blocked(job.externalContext)) {
    entries.set("memory/notes/mesh.md", job.externalContext.slice(0, 4000));
  }
  let remaining = 128;
  function visit(path: string, prefix: string, parents: Directory[], depth: number) {
    try {
      const chain = [...parents, directory(path)];
      const dir = opendirSync(path);
      try {
        while (remaining > 0) {
          const entry = dir.readSync();
          if (!entry) break;
          --remaining;
          const { name } = entry;
          if (!safeName.test(name) || privateName.test(name) || /[ .]$/.test(name)) continue;
          const file = join(path, name);
          if (entry.isDirectory() && depth > 0) {
            visit(file, prefix + name + "/", chain, depth - 1);
          } else if (entry.isFile() && (!only || only === prefix + name) && /\.(txt|md|json|csv)$/i.test(name)) {
            const text = document(file, chain);
            if (!text || blocked(text)) continue;
            // Old grants shared only the start of flat documents.
            const visible = job.meshNested || text.length <= 3000 ? text : text.slice(0, Math.max(0, text.lastIndexOf("\n", 3000)));
            if (visible) entries.set(prefix + name, visible);
          }
        }
      } finally { dir.closeSync(); }
    } catch { /* Missing, moved or inaccessible directories contribute nothing. */ }
  }
  if (cwd && (!only || only.startsWith("mesh/"))) {
    try {
      const parents = managed ? [directory(dirname(cwd)), directory(cwd)] : [directory(cwd)];
      visit(join(cwd, "mesh"), "mesh/", parents, job.meshNested ? 4 : 0);
    } catch { /* Invalid workspace. Never fall back to the process cwd. */ }
  }
  return entries;
}
