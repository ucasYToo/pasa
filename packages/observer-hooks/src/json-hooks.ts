import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { shellCommand, type HookAdapter } from "./adapter.js";

type Group = { hooks?: { type?: string; command?: string; timeout?: number }[] };
type Settings = { hooks?: Record<string, Group[]> };
function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value);
}

// Keep unknown settings, matchers and third-party commands intact. Never
// replace malformed or symlinked configuration with an empty object.
export function jsonHookAdapter(path: () => string, events: readonly string[]): HookAdapter {
  function read() {
    const file = path();
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error("Invalid hook configuration");
    const raw = stat ? readFileSync(file, "utf8") : undefined;
    const root: Settings = raw === undefined ? {} : JSON.parse(raw);
    if (!record(root) || (root.hooks !== undefined && !record(root.hooks))) throw new Error("Invalid hook settings");
    const hooks = root.hooks ??= {};
    for (const event of events) {
      const groups = hooks[event];
      if (groups !== undefined && (!Array.isArray(groups) || groups.some(group =>
        !record(group) || !Array.isArray(group.hooks)))) throw new Error("Invalid hook group");
    }
    return { file, root, hooks, raw };
  }
  return {
    paths: () => [path()],
    registered(command) {
      const { hooks } = read();
      const target = shellCommand(command);
      return events.every(event => hooks[event]?.some(group => group.hooks?.some(item =>
        item?.type === "command" && item.command === target)));
    },
    configure(command, enabled) {
      const { file, root, hooks, raw } = read();
      const target = shellCommand(command);
      let changed = false;
      for (const event of events) {
        const groups = hooks[event] ?? [];
        let found = false;
        for (const group of [...groups]) {
          const remaining = group.hooks!.filter(item => {
            if (item?.type !== "command" || item.command !== target) return true;
            if (enabled && !found) { found = true; return true; }
            changed = true;
            return false;
          });
          if (remaining.length === group.hooks!.length) continue;
          if (remaining.length) group.hooks = remaining;
          else groups.splice(groups.indexOf(group), 1);
        }
        if (enabled && !found) {
          groups.push({ hooks: [{ type: "command", command: target, timeout: 3 }] });
          changed = true;
        }
        if (groups.length) hooks[event] = groups;
        else delete hooks[event];
      }
      if (!changed) return;
      if (!Object.keys(hooks).length) delete root.hooks;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temp = file + ".pasa-" + randomUUID();
      try {
        writeFileSync(temp, JSON.stringify(root, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        if (read().raw !== raw) throw new Error("Settings changed during registration");
        renameSync(temp, file);
      } finally { rmSync(temp, { force: true }); }
    },
  };
}
