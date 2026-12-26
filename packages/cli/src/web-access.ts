import { isUtf8 } from "node:buffer";
import { readFile, stat } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import type { launchProfile } from "./autostart.js";

const maxBytes = 1024;
const passwordRequired = "Set PASA_WEB_PASSWORD, use --password-file PATH or run --password in a terminal. 请设置环境变量 PASA_WEB_PASSWORD、指定 --password-file 或在终端使用 --password。";

async function hiddenPassword(): Promise<string> {
  if (!process.stdin.isTTY) throw new TypeError(passwordRequired);
  // Readline controls raw mode and line editing. Send all echo, including redraws, to a sink.
  const input = createInterface({
    input: process.stdin, terminal: true, historySize: 0,
    output: new Writable({ write(_chunk, _encoding, done) { done(); } }),
  });
  const cancel = new AbortController();
  input.once("SIGINT", () => cancel.abort());
  input.once("close", () => cancel.abort());
  try {
    process.stderr.write("Web password (hidden, 12+ characters) / Web 密码（隐藏输入，至少 12 个字符）: ");
    return await input.question("", { signal: cancel.signal });
  } catch {
    throw new TypeError("Password input cancelled. 已取消密码输入。");
  } finally {
    input.close();
    process.stderr.write("\n");
  }
}

async function filePassword(path: string): Promise<string> {
  try {
    const file = await stat(path);
    if (!file.isFile() || file.size > maxBytes + 2) throw new TypeError();
    const bytes = await readFile(path);
    if (!isUtf8(bytes)) throw new TypeError();
    return bytes.toString("utf8").replace(/\r?\n$/, "");
  } catch {
    throw new TypeError("Check --password-file. Use one UTF-8 line of at most 1024 bytes. 请检查密码文件，需为单行 UTF-8 文本，最多 1024 字节。");
  }
}

/** Consume the environment secret before any runtime, IM or other child processes start. */
export async function readWebAccess(profile: ReturnType<typeof launchProfile>): Promise<{
  host: "127.0.0.1" | "0.0.0.0"; password: string; origin?: string;
} | undefined> {
  let password = process.env.PASA_WEB_PASSWORD;
  delete process.env.PASA_WEB_PASSWORD;
  if (!profile.web) return;
  const { host = "127.0.0.1", origin, passwordFile } = profile;
  if (passwordFile) {
    if (password !== undefined || profile.password) {
      throw new TypeError("Use --password-file alone. 使用密码文件时请移除 PASA_WEB_PASSWORD 和 --password。");
    }
    password = await filePassword(passwordFile);
  } else if (profile.password && password === undefined) password = await hiddenPassword();

  if (password === undefined) {
    if (host === "0.0.0.0" || origin) throw new TypeError(passwordRequired);
    return;
  }
  if (!password.trim() || Buffer.byteLength(password) > maxBytes || [...password].length < 12 || /[\0\r\n\u0085\u2028\u2029]/.test(password)) {
    throw new TypeError("Use a single-line password of 12+ characters, up to 1024 bytes. 密码须为非空白单行，至少 12 个字符，最多 1024 字节。");
  }
  return { host, password, ...(origin && { origin }) };
}
