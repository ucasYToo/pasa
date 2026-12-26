import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { MemoryStore } from "@pasa/types";

type Preferences = Pick<MemoryStore, "list" | "set" | "forget">;

export function preferenceFile(directory: string): Preferences {
  const file = join(directory, "preferences.json");

  function checkDirectory() {
    if (!lstatSync(directory).isDirectory()) throw new Error("Invalid PA directory / PA 目录无效");
  }

  function read() {
    checkDirectory();
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return { data: new Map<string, string>(), updatedAt: 0 };
    if (!stat.isFile()) throw new Error("Expected a regular preferences.json file / 偏好必须是普通文件");
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const updatedAt = Math.trunc(fstatSync(fd).mtimeMs);
      const text = readFileSync(fd, "utf8");
      const invalid = new TypeError("Expected a JSON object of strings in preferences.json / 偏好文件应为字符串键值对象");
      let data;
      try { data = JSON.parse(text); } catch { throw invalid; }
      if (!data || typeof data !== "object" || Array.isArray(data)
          || Object.values(data).some(value => typeof value !== "string")) throw invalid;
      return { data: new Map(Object.entries<string>(data)), updatedAt };
    } finally { closeSync(fd); }
  }

  function save(data: Map<string, string>) {
    checkDirectory();
    const tmp = join(directory, ".preferences-" + randomUUID());
    try {
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(data), null, 2) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(tmp, file);
    } finally { rmSync(tmp, { force: true }); }
  }

  checkDirectory();
  if (!lstatSync(file, { throwIfNoEntry: false })) writeFileSync(file, "{}\n", { flag: "wx", mode: 0o600 });

  return {
    list() {
      const { data, updatedAt } = read();
      return [...data.keys()].sort().map(key => ({ key, value: data.get(key)!, updatedAt }));
    },
    set(key, value) {
      if (typeof key !== "string" || typeof value !== "string") throw new TypeError("Expected text / 请输入文本");
      save(read().data.set(key, value));
    },
    forget(key) {
      const { data } = read();
      if (!data.delete(key)) return false;
      save(data);
      return true;
    },
  };
}
