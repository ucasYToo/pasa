import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { jsonHookAdapter } from "./adapter.js";

export const claudeAdapter = jsonHookAdapter(
  () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json"),
  ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure",
    "Stop", "StopFailure", "SessionEnd"],
);
