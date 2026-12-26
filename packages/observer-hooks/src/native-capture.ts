import { realpathSync } from "node:fs";
import { isAbsolute, normalize } from "node:path";
import { exchange } from "./transport.js";

// A temporary worktree may already be gone when the harness emits SessionEnd.
function workingDirectory(cwd: string) {
  try { return realpathSync(cwd); }
  catch { return normalize(cwd); }
}

// A harness can interpret stdout as instructions. Observe without replying.
async function capture() {
  const [, , runtime, registration] = process.argv;
  if (!registration || !runtime || process.env.PASA_MANAGED === "1" || process.env.PASA_HOOK_INSTANCE) return;
  let raw = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    raw += chunk;
    if (raw.length > 8 * 1024 * 1024) return;
  }
  const input = JSON.parse(raw);
  if (input.agent_id || input.subagent_id || typeof input.cwd !== "string" || !isAbsolute(input.cwd)) return;
  const event = input.hook_event_name;
  const value = event === "UserPromptSubmit" ? input.prompt : event === "Stop" ? input.last_assistant_message : undefined;
  const usage = input.token_usage;
  // No transcript file access. Pass only public turn text and a metadata allowlist.
  const packet = {
    runtime, event, workspace: workingDirectory(input.cwd), sessionId: input.session_id ?? input.thread_id,
    turn: input.turn_id, tool: input.tool_name, call: input.tool_use_id ?? input.request_id,
    model: input.model, failed: input.status === "failed" || input.tool_response?.is_error === true,
    ...(typeof value === "string" && { text: value.length > 48000 ? value.slice(0, 48000) + " …" : value }),
    ...(usage && { usage: {
      inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cachedInputTokens: usage.cached_input_tokens,
    } }),
  };
  const reply = await exchange(registration, packet, packet.workspace);
  reply?.socket.end();
}

void capture().catch(() => {});
