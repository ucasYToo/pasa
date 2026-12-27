import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { definePlugin, withRuntimeModels, runtimeProviderKey, toolMetadata, type RuntimeModelSupport } from "@pasa/types";
import {
  modelId, probeModels, processConfig, provideProcess, runLines, sessionConfig, usage, validateSelection,
  type ProcessConfig, type Request,
} from "@pasa/runtime-process";

const desktop = "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh";
interface Config extends ProcessConfig {
  provider: "deepseek-account" | "deepseek-official";
}

function defaultProvider(): Config["provider"] {
  return process.env.DEEPSEEK_API_KEY ? "deepseek-official" : "deepseek-account";
}

const efforts = ["off", "low", "high", "max"];
const flash = "deepseek-flash";
function parseConfig(input: unknown = {}): Config {
  const command = process.platform === "darwin" && existsSync(desktop) ? desktop : "dsh";
  const config = processConfig(input, command, ["provider"]);
  validateSelection(config, efforts);
  const { provider = defaultProvider() } = input as { provider?: string };
  if (provider !== "deepseek-account" && provider !== "deepseek-official") {
    throw new TypeError("Expected deepseek-account or deepseek-official");
  }
  return { ...config, provider };
}

// SDK has no model/list. Its local schema advertises the bundled catalog; the
// account's actual entitlement is checked by the SDK on initialize.
async function discover(config: Config) {
  const raw = await probeModels(config, ["--profile", "sdk", "--dump-config-schema"]).catch(error => {
    // dsh exits 1 for unrelated unprojectable schema fields, but still emits the schema.
    if (error.code === 1 && typeof error.stdout === "string") return error.stdout;
    throw error;
  });
  const schema = JSON.parse(raw);
  const entries: { id: string; configRef: string }[] = schema["x-cordis"].entries;
  function properties(id: string) {
    const ref = entries.find(e => e.id === id)?.configRef;
    if (!ref?.startsWith("#/$defs/")) return;
    return schema.$defs[ref.slice("#/$defs/".length)].anyOf.find((v: { properties?: object }) => v.properties)?.properties;
  }
  const catalog = properties("llm-deepseek").models.default;
  const models: { id: string; label?: string }[] = [];
  for (const row of catalog) {
    if (modelId(row?.id)) models.push({ id: row.id, ...(typeof row.name === "string" && { label: row.name }) });
  }
  if (!models.length) throw new Error("DeepSeek Harness model metadata unavailable");
  type Choice = { const?: string; anyOf?: Choice[] };
  const choices = (schema: Choice): string[] => schema.const ? [schema.const] : schema.anyOf?.flatMap(choices) ?? [];
  const provider = config.provider === "deepseek-account" ? "llm-deepseek-account" : "llm-deepseek";
  const supported = choices(properties(provider)?.reasoningEffort ?? {});
  return { models, efforts: supported.length ? efforts.filter(e => supported.includes(e)) : efforts };
}

const deepseekModels: RuntimeModelSupport = {
  async list(input) {
    const config = parseConfig(input);
    const catalog = await discover(config).catch(() => ({
      fallback: true,
      models: [{ id: flash, label: "DeepSeek Flash" }, { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" }], efforts,
    }));
    return { ...catalog, custom: true, defaultModel: config.model ?? flash };
  },
  validate(selection) { validateSelection(selection, efforts); },
};

export function deepseekResumeScope(cwd: string, provider = defaultProvider()): string {
  return JSON.stringify(["deepseek", provider, process.env.DSH_HOME ?? "", cwd]);
}

interface HarnessFrame {
  jsonrpc: string;
  id?: number;
  error?: unknown;
  result?: unknown;
  method?: string;
  params?: { sessionId: string; event: { type: string; data: {
    turn: number;
    callId?: string;
    name?: string;
    error?: unknown;
    reason?: { kind: string };
    usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number };
    message?: {
      role: string;
      source?: { kind: string };
      content: { type: string; text?: string }[];
      toolCallId?: string;
      isError?: boolean;
    };
  } } };
}

// The SDK profile supports Desktop login. The standalone sdk-minimal profile
// uses an API key and a persistent unrestricted shell, so don't use it here.
function overlay({ options }: Request, restricted: boolean) {
  const disabled = [
    "tool-plugin-manager", "session-log-deepseek", "session-title-llm", "plugin-package-inventory-deepseek",
    "session-telemetry-otel", "tool-bash", "tool-pwsh", "tool-jobs", "agent-instructions", "skill-filesystem",
    "tool-skill", "upstream-skills", "tool-agent-team", "tool-subagent-control", "tool-subagent",
    "tool-subagent-fork", "tool-workflow", "tool-todo", "tool-goal", "tool-web", "mcp-resources",
    "tool-document", "tool-schedule", "tool-ask-user", "tool-cordis", "mcp-manager", "present",
    "schedule", "skill-office",
  ];
  if (options.tools === "none") disabled.push("tool-fs", "tool-fs-search");
  // The SDK requires its native registry even for zero tools. Block the
  // providers, local file references and plugin management instead.
  if (restricted) disabled.push(
    "attachment-local", "file-reference-local", "deliverable-file-references", "file-upload",
    "plugin-manager", "hmr", "typert-gateway", "remote-access", "shell-env",
    "tool-registry-ptc", "creation-recommendations", "plugin-recommendations", "action-cards",
  );
  return [
    ...disabled.map(id => ({ id, disabled: true })),
    ...(options.tools === "none" ? [] : [{ id: "tool-fs", config: { write: false, edit: false, applyPatch: false } }]),
    ...(options.instructions ? [{ id: "system-prompt", config: { personaPrefix: options.instructions } }] : []),
  ];
}

// Each SDK instance runs one session, one RPC at a time. Keep draining stdout
// even while the PA is idle so a crashed process is never reused.
class Harness {
  private readonly stop = new AbortController();
  private readonly exited: Promise<void>;
  private stdin!: Writable;
  private error: unknown;
  private sequence = 0;
  private pending?: { resolve(): void; reject(error: unknown): void };
  private observe?: (frame: HarnessFrame) => void;
  pid: number | undefined;

  constructor(config: Config, directory: string, readonly sessionId: string, readonly settings: string) {
    const args = ["--profile", "sdk", "--patch", join(directory, "turn.json")];
    this.exited = runLines<HarnessFrame>(config, args, { DSH_PERMISSION_MODE: "read-only" }, this.stop.signal,
      (stdin, pid) => { this.stdin = stdin; this.pid = pid; },
      frame => {
        if (frame.jsonrpc !== "2.0") throw new Error("Invalid DeepSeek Harness response");
        if (!("id" in frame)) return this.observe?.(frame);
        if (!this.pending || frame.id !== this.sequence || frame.error || !frame.result) {
          throw new Error("DeepSeek Harness RPC failed");
        }
        this.pending.resolve();
        delete this.pending;
      }).catch(error => { this.error = error; }).finally(() => {
        this.pid = undefined;
        this.pending?.reject(this.error ?? new Error("DeepSeek Harness exited during a turn"));
        delete this.pending;
      });
  }

  private rpc(method: string, params: object = {}) {
    return new Promise<void>((resolve, reject) => {
      if (this.pending || !this.pid) throw this.error ?? new Error("DeepSeek Harness is unavailable");
      this.pending = { resolve, reject };
      this.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++this.sequence, method, params }) + "\n");
    });
  }

  async run(config: Config, request: Request, keep: boolean) {
    const { id: sessionId, text, signal } = request;
    const abort = () => this.stop.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      if (!this.sequence) {
        const { model = flash, effort } = request.options;
        await this.rpc("initialize", { provider: config.provider, model, cwd: config.cwd,
          ...(effort && { reasoningEffort: effort }) });
        if (request.resume) {
          await this.rpc("session/resume", { sessionId, permissionMode: "read-only" });
          // Resume restores the persisted working directory, overriding initialize.
          if (request.options.cwd) await this.rpc("session/working-directory/set", { sessionId, path: config.cwd });
        }
      }
      let turn: number | undefined;
      let answer = "";
      let completed = false;
      this.observe = frame => {
        if (frame.method !== "session.event" || frame.params?.sessionId !== sessionId) return;
        const { type, data } = frame.params.event;
        if (type === "turn/start" && Number.isSafeInteger(data.turn)) {
          turn = data.turn;
          completed = false;
          answer = "";
        }
        if (turn === undefined || data?.turn !== turn || completed) return;
        if (type === "assistant/message" && data.message?.role === "assistant" && data.message.source?.kind === "model") {
          const u = data.usage;
          usage(request, u?.inputTokens, u?.outputTokens, u?.cacheReadTokens);
          answer = data.message.content
            .map(part => part.type === "text" && typeof part.text === "string" ? part.text : "").join("");
        } else if (type === "tool/call" && typeof data.callId === "string") {
          answer = "";
          request.emit({ type: "tool", id: data.callId, ...toolMetadata(data.name), phase: "started" });
        } else if (type === "tool/result" && typeof data.message?.toolCallId === "string") {
          request.emit({ type: "tool", id: data.message.toolCallId,
            phase: data.error || data.message.isError ? "failed" : "completed" });
        } else if (type === "turn/end") {
          if (data.reason?.kind !== "completed") {
            throw new Error(`DeepSeek Harness turn failed. Check the ${config.provider} login or API key.`);
          }
          completed = true;
        }
      };
      await this.rpc("session/prompt", { sessionId, contentBlocks: [{ type: "text", text }] });
      await this.rpc("session/wait", { sessionId });
      if (!completed || !answer.trim()) throw new Error("No DeepSeek Harness final answer");
      if (!keep) await this.close();
      return answer;
    } catch (error) {
      abort();
      await this.exited;
      throw error;
    } finally {
      delete this.observe;
      signal.removeEventListener("abort", abort);
    }
  }

  async close() {
    const timer = setTimeout(() => this.stop.abort(), 1_500).unref();
    try {
      if (this.pid) {
        if (this.pending) this.stop.abort();
        else {
          await this.rpc("shutdown");
          this.stdin.end();
        }
      }
      await this.exited;
      if (this.error) throw this.error;
    } finally {
      clearTimeout(timer);
    }
  }
}

// Native projects support both skill roots. Our managed SDK overlay turns
// discovery off and receives only the host's role-specific instructions.
const workspace = {
  entry: "AGENTS.md", skillRoots: [".dsh/skills", ".agents/skills"], discovery: "disabled", instructionField: "personaPrefix",
} as const;

const createDeepseekPlugin = (restricted: boolean) => withRuntimeModels(definePlugin({
  manifest: {
    id: "runtime-deepseek",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    provides: { [runtimeProviderKey]: "1.0.0" },
  },
  schema: { parse: parseConfig },
  setup(ctx, parsed) {
    const config: Config = restricted ? { ...parsed, textOnly: true, environmentKeys: parsed.provider === "deepseek-account"
      ? ["DSH_HOME"] : ["DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL"] } : parsed;
    const scope = (cwd: string) => deepseekResumeScope(cwd, config.provider);
    type Role = "pa" | "shadow";
    const residents = new Map<Role, Harness>();
    const busy = new Set<Role>();
    async function releaseMain(role?: Role): Promise<void> {
      if (!role) {
        await Promise.all([...residents.keys()].map(releaseMain));
        return;
      }
      const current = residents.get(role);
      residents.delete(role);
      if (current?.pid) await current.close().catch(() => {});
    }
    async function run(request: Request, keep: boolean) {
      deepseekModels.validate(request.options);
      const role = request.options.residentRole ?? "pa";
      const main = residents.get(role);
      const launcher = sessionConfig(config, request.options);
      const patch = overlay(request, restricted);
      const settings = JSON.stringify([launcher.cwd, request.options.model ?? flash, request.options.effort, patch]);
      // Both the persona and the SDK initialize route live for a process.
      // Resume the same conversation in a new process if either changes.
      if (keep && main?.pid && main.sessionId === request.id && main.settings === settings) {
        return main.run(launcher, request, true);
      }
      if (keep || main?.sessionId === request.id) await releaseMain(role);
      const directory = await mkdtemp(join(tmpdir(), "pasa-dsh-"));
      try {
        // The SDK persists sessions by default. Scope its JSONL journal to the
        // disposable patch directory and leave the user's regular profile alone.
        const turn = request.options.ephemeral ? [...patch,
          { id: "session-persistence-jsonl", config: { root: join(directory, "sessions") } },
          { id: "session-projection-cache", disabled: true },
        ] : patch;
        await writeFile(join(directory, "turn.json"), JSON.stringify(turn), { mode: 0o600 });
        request.signal.throwIfAborted();
        const harness = new Harness(launcher, directory, request.id, settings);
        if (keep) residents.set(role, harness);
        return await harness.run(launcher, request, keep);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
    provideProcess(ctx, "deepseek", config, async request => {
      if (!request.options.keepAlive) return run(request, false);
      const role = request.options.residentRole ?? "pa";
      if (busy.has(role)) throw new Error("DeepSeek main session busy");
      busy.add(role);
      try { return await run(request, true); }
      finally { busy.delete(role); }
    }, scope, {
      workspace,
      releaseMain,
      mainProcess: (role = "pa") => {
        const main = residents.get(role);
        return main?.pid ? { pid: main.pid, sessionId: main.sessionId } : undefined;
      },
    });
  },
}), deepseekModels, workspace);

export const deepseekPlugin = createDeepseekPlugin(false);
export const restrictedDeepseekPlugin = createDeepseekPlugin(true);
