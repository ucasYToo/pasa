import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { HookAdapter } from "./adapter.js";

// Use per-profile overlays. A home-level patch also changes SDK profiles and
// can prevent the DSH settings editor from updating its own preferences.
function paths() {
  const home = resolve(process.env.DSH_HOME || join(homedir(), ".dsh"));
  return ["desktop", "web", "headless"].map(profile => join(home, "profiles", profile, "cordis.patch.yml"));
}

function read(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error("Expected a regular DSH profile file");
  return entry ? readFileSync(path, "utf8") : undefined;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 20);
}

function registration(command: readonly string[]) {
  const key = digest(JSON.stringify(command));
  const id = "pasa-observer-" + key;
  const module = id + ".mjs";
  const body = readFileSync(new URL("./dsh-hook.js", import.meta.url), "utf8").replace(/^\/\/# sourceMappingURL=.*$/m, "");
  const source = "// " + id + " " + digest(body) + "\n" + body;
  const line = "- " + JSON.stringify({ insert: [{ id, name: "./" + module, config: { command } }] });
  return { id, module, source, line };
}

// DSH overlays contain custom !!js values. Preserve every existing patch and
// comment verbatim. Refuse an unfamiliar layout instead of reserializing it.
function edit(raw: string, line: string, enabled: boolean) {
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(newline);
  const at = lines.indexOf(line);
  if (enabled === (at !== -1)) return raw;
  const content = (row: string) => !/^\s*(?:#|$)/.test(row);
  if (!enabled) {
    lines.splice(at, 1);
    if (!lines.some(content)) lines.splice(at, 0, "[]");
    return lines.join(newline);
  }
  const first = lines.findIndex(content);
  if (first >= 0 && lines[first]!.trim() === "[]") {
    lines[first] = line;
    return lines.join(newline);
  }
  if ((first >= 0 && !/^-\s/.test(lines[first]!)) || /^(?:\.\.\.|---)\s*$/m.test(raw)) {
    throw new Error("Expected a DSH patch list");
  }
  return raw + (raw && !raw.endsWith("\n") ? newline : "") + line + newline;
}

function replace(file: string, before: string | undefined, after: string | undefined) {
  if (before === after) return;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + ".pasa-" + randomUUID();
  try {
    if (after !== undefined) writeFileSync(temp, after, { mode: 0o600, flag: "wx" });
    if (read(file) !== before) throw new Error("DSH settings changed during registration");
    if (after === undefined) rmSync(file);
    else renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

export const dshAdapter: HookAdapter = {
  paths,
  registered(command) {
    const { module, source, line } = registration(command);
    return paths().every(file => read(file)?.split(/\r?\n/).includes(line) && read(join(dirname(file), module)) === source);
  },
  configure(command, enabled) {
    const { id, module, source, line } = registration(command);
    // Validate all targets before changing any profile. Install the standalone
    // module first and remove the reference first on uninstall.
    const changes = paths().flatMap(file => {
      const plugin = join(dirname(file), module);
      const old = read(plugin);
      const raw = read(file);
      // Recognize an intact copy installed by an older Pasa release too.
      if (old !== undefined) {
        const header = old.indexOf("\n");
        if (old.slice(0, header) !== "// " + id + " " + digest(old.slice(header + 1))) {
          throw new Error("DSH observer module changed");
        }
      }
      if (raw?.includes(id) && !raw.split(/\r?\n/).includes(line)) throw new Error("DSH observer entry changed");
      const patch = { file, before: raw, after: raw === undefined && !enabled ? undefined : edit(raw ?? "", line, enabled) };
      const script = { file: plugin, before: old, after: enabled ? source : undefined };
      return enabled ? [script, patch] : [patch, script];
    });
    let done = 0;
    try {
      for (const { file, before, after } of changes) {
        replace(file, before, after);
        done++;
      }
    } catch (error) {
      for (const { file, before, after } of changes.slice(0, done).reverse()) replace(file, after, before);
      throw error;
    }
  },
};
