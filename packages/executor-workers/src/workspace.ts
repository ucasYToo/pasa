import { lstatSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { Worker } from "./index.js";

export const workerRoot = (pa: string) => resolve(pa, "workers");

// Empty cwd is a policy, not a stored absolute path. Follow PA when it moves.
export function workerDirectory(pa: string, worker: Pick<Worker, "id" | "cwd">) {
  if (worker.cwd) return resolve(worker.cwd);
  if (!/^[A-Za-z0-9._-]+$/.test(worker.id) || worker.id === "." || worker.id === "..") {
    throw new TypeError("无效的 Worker ID");
  }
  return join(workerRoot(pa), worker.id);
}

export function existingDirectory(path: string) {
  try {
    if (isAbsolute(path) && statSync(path).isDirectory()) return resolve(path);
  } catch { /* Do not include filesystem details in a user-visible receipt. */ }
  throw new Error("工作目录不存在或无法访问，请重新选择目录。");
}

export function prepareWorkerDirectory(pa: string, worker: Pick<Worker, "id" | "cwd">) {
  const directory = workerDirectory(pa, worker);
  if (worker.cwd) return existingDirectory(directory);
  // Only create the two managed levels. Never replace an obstacle or follow
  // a link outside the PA workspace when preparing a default directory.
  for (const path of [workerRoot(pa), directory]) {
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(path).isDirectory()) {
        throw new Error("无法创建默认 Worker 目录，请检查工作目录或手动指定目录。");
      }
    }
  }
  return directory;
}
