// Standalone Cordis plugin, installed beside each DSH profile. No Pasa or
// DSH imports: uninstalling the Pasa package must not break the host loader.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

export const name = "pasa-observer";

interface Session {
  id: string;
  header: { cwd?: string; parentSession?: unknown };
}
interface Content {
  role?: string;
  source?: { kind?: string; model?: string };
  content?: { type: string; text?: string }[];
  isError?: boolean;
  toolCallId?: string;
}
interface SessionEvent {
  type: string;
  data: Content & {
    turn?: number;
    model?: string;
    callId?: string;
    name?: string;
    error?: unknown;
    reason?: { kind?: string };
    message?: Content;
    usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number };
  };
}
interface Context {
  on(event: "session/created" | "session/disposed", listen: (session: Session) => void): void;
  on(event: "session/event", listen: (session: Session, event: SessionEvent) => void): void;
  on(event: "agent/assistant-stream", listen: (input: { frame: { type: string }; agent: { session: Session } }) => void): void;
}

function publicText(message: Content) {
  return message.content?.filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("") ?? "";
}

export function apply(ctx: Context, options?: { command: [string, string, ...string[]] }) {
  if (process.env.PASA_MANAGED === "1" || process.env.PASA_HOOK_INSTANCE) return;
  if (!Array.isArray(options?.command) || !existsSync(options.command[1])) return;
  const [node, ...args] = options.command;
  const sessions = new Map<string, {
    turn?: string; model?: string; answer: string; tools: Map<string, string>;
    send(event: string, fields?: object): void;
  }>();

  function start(session: Session) {
    const { id, header } = session;
    if (!header?.cwd || header.parentSession || sessions.has(id)) return;
    const cwd = header.cwd;
    // Keep event order without holding up the model. No shell, argv prompt
    // or model credentials are needed by the local capture process.
    let tail = Promise.resolve();
    const state = {
      answer: "", tools: new Map<string, string>(),
      send(hook_event_name: string, fields?: object) {
        const body = JSON.stringify({ hook_event_name, session_id: id, cwd, turn_id: sessions.get(id)?.turn, ...fields });
        tail = tail.then(() => new Promise<void>(resolve => {
          const child = spawn(node, args, {
            stdio: ["pipe", "ignore", "ignore"], timeout: 2500,
            env: { TMPDIR: process.env.TMPDIR, HOME: process.env.HOME },
          });
          child.on("error", () => resolve());
          child.on("close", () => resolve());
          child.stdin.on("error", () => {});
          child.stdin.end(body);
        })).catch(() => {});
      },
    };
    sessions.set(id, state);
    state.send("SessionStart");
  }

  ctx.on("session/created", start);
  ctx.on("session/disposed", ({ id }) => {
    sessions.get(id)?.send("SessionEnd");
    sessions.delete(id);
  });
  ctx.on("agent/assistant-stream", ({ frame, agent }) => {
    // The start boundary is useful. Chunk contents may include reasoning.
    if (frame.type !== "start") return;
    const state = sessions.get(agent.session.id);
    state?.send("ModelStart", { model: state.model });
  });
  ctx.on("session/event", (session, { type, data }) => {
    if (type === "turn/start") start(session); // A resumed session can already exist.
    const state = sessions.get(session.id);
    if (!state || !data) return;
    const { message, usage } = data;
    if (type === "turn/start") {
      state.answer = "";
      state.tools.clear();
      if (Number.isInteger(data.turn)) state.turn = String(data.turn);
    } else if (type === "user/message" && data.role === "user" && data.source?.kind === "user") {
      state.send("UserPromptSubmit", { prompt: publicText(data) });
    } else if (type === "request/context" && typeof data.model === "string") {
      state.model = data.model;
    } else if (type === "assistant/message" && message?.role === "assistant" && message.source?.kind === "model") {
      state.answer = publicText(message);
      state.send("ModelEnd", { model: message.source.model ?? state.model, token_usage: usage && {
        input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, cached_input_tokens: usage.cacheReadTokens,
      } });
    } else if (type === "assistant/attempt") {
      state.send("ModelEnd", { model: state.model, status: "failed" });
    } else if (type === "tool/call" && data.callId && data.name) {
      state.answer = "";
      state.tools.set(data.callId, data.name);
      state.send("PreToolUse", { tool_name: data.name, tool_use_id: data.callId });
    } else if (type === "tool/result" && message?.toolCallId) {
      const tool_use_id = message.toolCallId;
      state.send(data.error || message.isError ? "PostToolUseFailure" : "PostToolUse",
        { tool_name: state.tools.get(tool_use_id), tool_use_id });
      state.tools.delete(tool_use_id);
    } else if (type === "turn/end") {
      if (data.reason?.kind === "completed") state.send("Stop", { last_assistant_message: state.answer });
      else state.send(data.reason?.kind === "interrupted" ? "Interrupt" : "StopFailure");
      state.answer = "";
    }
  });
}
