import { definePlugin, withRuntimeModels, runtimeProviderKey, toolMetadata, type RuntimeModelCatalog, type RuntimeModelSupport } from "@pasa/types";
import {
  modelId, probeModels, processConfig, provideProcess, runLines, sessionConfig, usage, validateSelection,
  type ProcessConfig, type Request,
} from "@pasa/runtime-process";

const efforts = ["low", "medium", "high", "xhigh", "max"];
const streamArgs = [
  "--print", "--verbose", "--output-format", "stream-json", "--safe-mode", "--strict-mcp-config",
  "--disable-slash-commands", "--permission-mode", "dontAsk", "--system-prompt-snapshot", "off",
];

function parseConfig(input?: unknown) {
  const config = processConfig(input, "claude");
  validateSelection(config, efforts);
  return config;
}

// An SDK initialize control request returns CLI aliases without submitting a user turn.
async function discover(config: ProcessConfig): Promise<RuntimeModelCatalog> {
  const input = JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } });
  const output = await probeModels(config, [
    ...streamArgs, "--tools", "", "--no-session-persistence", "--input-format", "stream-json",
  ], input + "\n", { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    const reply = frame?.response;
    if (frame?.type !== "control_response" || reply?.request_id !== "models" || reply.subtype !== "success") continue;
    const models: RuntimeModelCatalog["models"][number][] = [];
    const aliases = new Map<string, string>();
    let resolved: string | undefined;
    for (const row of reply.response.models) {
      if (!modelId(row?.value)) continue;
      if (row.value === "default") {
        if (modelId(row.resolvedModel)) resolved = row.resolvedModel;
        continue;
      }
      const label = typeof row.displayName === "string" ? row.displayName : row.value;
      if (modelId(row.resolvedModel)) aliases.set(row.resolvedModel, row.value);
      const levels = row.supportsEffort === false ? [] : Array.isArray(row.supportedEffortLevels)
        ? efforts.filter(level => row.supportedEffortLevels.includes(level)) : efforts;
      models.push({ id: row.value, label, efforts: levels });
    }
    if (resolved && !aliases.has(resolved)) models.unshift({ id: resolved });
    const defaultModel = config.model ?? (resolved && (aliases.get(resolved) ?? resolved));
    if (models.length) return { models, ...(defaultModel && { defaultModel }) };
  }
  throw new Error("Claude Code model metadata unavailable");
}

const claudeModels: RuntimeModelSupport = {
  async list(input) {
    const config = parseConfig(input);
    const catalog = await discover(config).catch(() => ({
      fallback: true,
      models: [{ id: "opus", label: "Opus" }, { id: "sonnet", label: "Sonnet" }, { id: "haiku", label: "Haiku" }],
      ...(config.model && { defaultModel: config.model }),
    }));
    return { ...catalog, efforts, custom: true };
  },
  validate(selection) { validateSelection(selection, efforts); },
};

interface ClaudeFrame {
  session_id: string;
  type: string;
  subtype?: string;
  parent_tool_use_id?: string;
  message?: { content?: { type: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean }[] };
  is_error?: boolean;
  stop_reason?: string;
  result?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  total_cost_usd?: number;
}

async function run(config: ProcessConfig, request: Request): Promise<string> {
  const { id, options } = request;
  claudeModels.validate(options);
  const args = [
    ...streamArgs, "--tools", options.tools === "none" ? "" : "Read,Glob,Grep",
    // @file attachments can be expanded before model tools are considered.
    ...(options.tools === "none" ? ["--settings", JSON.stringify({ permissions: { deny: ["Read", "Glob", "Grep"] } })] : []),
    ...(options.ephemeral ? ["--no-session-persistence"] : []),
    request.resume ? "--resume" : "--session-id", id,
  ];
  if (options.model) args.push("--model", options.model);
  if (options.effort) args.push("--effort", options.effort);
  if (options.instructions) args.push("--append-system-prompt", options.instructions);

  let answer: string | undefined;
  await runLines<ClaudeFrame>(config, args, {}, request.signal, stdin => stdin.end(request.text), frame => {
    if (frame.session_id !== id || frame.parent_tool_use_id) return;
    if ((frame.type === "assistant" || frame.type === "user") && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (frame.type === "assistant" && block.type === "tool_use" && typeof block.id === "string") {
          request.emit({ type: "tool", id: block.id, ...toolMetadata(block.name), phase: "started" });
        } else if (frame.type === "user" && block.type === "tool_result" && typeof block.tool_use_id === "string") {
          request.emit({ type: "tool", id: block.tool_use_id, phase: block.is_error ? "failed" : "completed" });
        }
      }
    }
    if (frame.type !== "result") return;
    if (frame.subtype !== "success" || frame.is_error !== false || typeof frame.result !== "string"
      || !frame.result.trim() || !["end_turn", "stop_sequence"].includes(frame.stop_reason ?? "")
      || answer !== undefined) {
      throw new Error("Claude Code turn failed or incomplete");
    }
    const u = frame.usage;
    usage(request, u?.input_tokens, u?.output_tokens, u?.cache_read_input_tokens, frame.total_cost_usd);
    answer = frame.result;
  });
  if (answer === undefined) throw new Error("Claude Code returned no final answer");
  return answer;
}

// The project layout is native, but our managed CLI uses --safe-mode.
const workspace = {
  entry: "CLAUDE.md", skillRoots: [".claude/skills"], discovery: "disabled", instructionField: "--append-system-prompt",
} as const;

const createClaudePlugin = (restricted: boolean) => withRuntimeModels(definePlugin({
  manifest: {
    id: "runtime-claude",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    provides: { [runtimeProviderKey]: "1.0.0" },
  },
  schema: { parse: parseConfig },
  setup(ctx, parsed) {
    const config: ProcessConfig = restricted ? { ...parsed, textOnly: true, environmentKeys: [
      "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL",
    ] } : parsed;
    provideProcess(ctx, "claude", config, request => run(sessionConfig(config, request.options), request),
      undefined, { workspace });
  },
}), claudeModels, workspace);

export const claudePlugin = createClaudePlugin(false);
export const restrictedClaudePlugin = createClaudePlugin(true);
