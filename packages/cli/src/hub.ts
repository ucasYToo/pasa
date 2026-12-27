import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { hubCode, startHub } from "@pasa/pack";

const directory = ".pasa";
const file = join(directory, "pack-hub.json");
const usage = "Use pasa hub [--host HOST] [--port N] or pasa hub code HOST[:PORT]. 使用 pasa hub --help zh 查看帮助。";
const invalid = "Invalid or inaccessible .pasa/pack-hub.json. 请检查中心配置与文件权限。";

function initialize() {
  const temporary = join(directory, ".pack-hub-" + randomUUID());
  const identity = { id: randomBytes(16).toString("hex"), secret: randomBytes(32).toString("base64url") };
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try { writeFileSync(fd, JSON.stringify(identity) + "\n"); } finally { closeSync(fd); }
    // Atomically publish a complete key. Concurrent starters read the winner.
    try { linkSync(temporary, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally { unlinkSync(temporary); }
}

function credentials(create: boolean): { id: string; secret: string } {
  try {
    if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) throw new Error();
    const existing = lstatSync(file, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error();
    if (create && !existing) initialize();
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 1024 || (process.platform !== "win32" && (stat.mode & 0o077))) throw new Error();
      const data = JSON.parse(readFileSync(fd, "utf8"));
      if (Object.keys(data).length !== 2 || typeof data.id !== "string" || !/^[a-f0-9]{32}$/.test(data.id)
          || typeof data.secret !== "string" || !/^[\w-]{43}$/.test(data.secret)
          || Buffer.from(data.secret, "base64url").toString("base64url") !== data.secret) throw new Error();
      return { id: data.id, secret: data.secret };
    } finally { closeSync(fd); }
  } catch (error) {
    if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Start pasa hub in this directory first. 请先在当前目录运行 pasa hub。");
    }
    // A JSON parse error can quote the secret.
    throw new Error(invalid);
  }
}

function portNumber(value: string, allowZero: boolean) {
  if (!/^\d{1,5}$/.test(value) || +value > 65535 || (!allowZero && !+value)) throw new Error(usage);
  return Number(value);
}

export async function hubCommand(args: string[]) {
  let host = "127.0.0.1", port = 43940;
  if (args[0] === "code") {
    const endpoint = /^([a-zA-Z0-9.-]{1,253})(?::(\d{1,5}))?$/.exec(args[1] ?? "");
    if (args.length !== 2 || !endpoint) throw new Error(usage);
    if (endpoint[2]) port = portNumber(endpoint[2], false);
    const identity = credentials(false);
    try { console.log(hubCode({ ...identity, host: endpoint[1]!, port })); }
    catch { throw new Error(usage); }
    return;
  }
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!, value = args[i + 1];
    if (!value || flags.has(flag)) throw new Error(usage);
    flags.add(flag);
    if (flag === "--port") port = portNumber(value, true);
    else if (flag === "--host" && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(value)) host = value;
    else throw new Error(usage);
  }
  const options = { ...credentials(true), host, port };
  const hub = await startHub(options).catch(() => {
    throw new Error("Cannot start Pasa Hub. Check the host and port. 无法启动中心，请检查监听地址和端口。");
  });
  try {
    await new Promise<void>(resolve => {
      function stop() {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        resolve();
      }
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      console.log(`Pasa Hub · ${host}:${hub.port}`);
    });
  } finally { await hub.close(); }
}
