import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { jsonHookAdapter, type HookAdapter } from "./adapter.js";

// Registration and trust are separate. Codex reviews hook definitions in /hooks.
// Never modify the user's trust settings in config.toml.
export const codexAdapter: HookAdapter = jsonHookAdapter(
  () => resolve(process.env.CODEX_HOME || join(homedir(), ".codex"), "hooks.json"),
  ["SessionStart", "UserPromptSubmit", "PreModelRequest", "PostModelRequest",
    "PreToolUse", "PostToolUse", "Stop", "Interrupt", "SessionEnd"],
);
