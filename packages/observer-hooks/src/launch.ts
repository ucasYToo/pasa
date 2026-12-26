import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { exchange, hooks } from "./transport.js";

function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

const command = [process.execPath, fileURLToPath(new URL("./capture.js", import.meta.url))].map(quote).join(" ");
const settings = {
  hooks: Object.fromEntries(Object.keys(hooks).map((name) =>
    [name, [{ hooks: [{ type: "command", command, timeout: 3 }] }]])),
};

const workspace = realpathSync(".");
const args = process.argv.slice(2);
const env = { ...process.env };
const link = env.PASA_MANAGED === "1" || args.includes("--bare") || args.some((arg) => /^--settings(?:=|$)/.test(arg))
  ? undefined : await exchange(workspace, { launch: true });
if (link && typeof link.data.instanceId === "string") {
  env.PASA_HOOK_INSTANCE = link.data.instanceId;
  env.PASA_HOOK_WORKSPACE = workspace;
  args.unshift("--settings", JSON.stringify(settings));
}
const child = spawn("claude", args, { stdio: "inherit", env });
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(name, () => child.kill(name));
}
child.on("error", () => console.error("无法启动 claude，请检查 PATH。"));
child.on("close", (code) => {
  link?.socket.end();
  process.exitCode = code ?? 1;
});
