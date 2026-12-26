import { realpathSync } from "node:fs";
import { exchange, hooks } from "./transport.js";

async function capture(): Promise<void> {
  if (process.env.PASA_MANAGED === "1") return;
  let raw = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    raw += chunk;
    if (raw.length > 1024 * 1024) return;
  }
  // Claude may include transcript paths, prompt or response text. None leave this process.
  const { cwd, session_id, hook_event_name, agent_id } = JSON.parse(raw);
  if (agent_id || typeof cwd !== "string" || typeof session_id !== "string" || !/^[0-9a-f-]{36}$/i.test(session_id)) return;
  if (typeof hook_event_name !== "string" || !Object.hasOwn(hooks, hook_event_name)) return;
  const workspace = realpathSync(cwd);
  if (workspace !== process.env.PASA_HOOK_WORKSPACE || workspace !== realpathSync(".")) return;
  const result = await exchange(workspace, {
    event: hook_event_name, sessionId: session_id, instanceId: process.env.PASA_HOOK_INSTANCE,
  });
  result?.socket.end();
}

void capture().catch(() => {});
