import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough, type Writable } from "node:stream";
import { promisify } from "node:util";
import {
  RuntimeUnavailableError, runtimeProviderKey, runtimeSelection,
  type PluginContext, type RuntimeEvent, type RuntimeProvider, type RuntimeSelection, type RuntimeSession, type RuntimeSessionOptions,
} from "@pasa/types";

export interface ProcessConfig extends RuntimeSelection {
  command: string;
  cwd: string;
  /** Internal adapter policy only. User-supplied processConfig cannot set it. */
  readonly environmentKeys?: readonly string[];
  readonly textOnly?: boolean;
}

function launchEnvironment({ environmentKeys }: ProcessConfig, version = false): NodeJS.ProcessEnv {
  if (!environmentKeys) return process.env;
  const keys = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL",
    "SYSTEMROOT", "USERPROFILE", "APPDATA", "LOCALAPPDATA"];
  if (!version) keys.push(...environmentKeys);
  const env: NodeJS.ProcessEnv = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function modelId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/@\[\]-]{0,199}$/.test(value);
}

export function validateSelection({ model, effort }: RuntimeSelection, efforts: readonly string[]) {
  if (model !== undefined && !modelId(model)) throw new TypeError("请检查模型 ID");
  if (effort !== undefined && !efforts.includes(effort)) throw new TypeError("运行时不支持这个推理强度");
}

export function processConfig(input: unknown = {}, command: string, extra: string[] = []): ProcessConfig {
  const allowed = ["command", "cwd", "model", "effort", ...extra];
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.entries(input).some(([k, v]) => !allowed.includes(k) || typeof v !== "string" || !v.trim())) {
    throw new TypeError(`Expected non-empty string options: ${allowed.join(", ")}`);
  }
  const config = input as Partial<ProcessConfig>;
  return { command: config.command ?? command, cwd: resolve(config.cwd ?? process.cwd()),
    ...(config.model && { model: config.model }), ...(config.effort && { effort: config.effort }) };
}

/** Relative launchers belong to their configured directory, even when the Worker runs elsewhere. */
export function sessionConfig<T extends ProcessConfig>(config: T, { cwd }: RuntimeSessionOptions): T {
  if (cwd === undefined || cwd === config.cwd) return config;
  const command = config.command.includes("/") || config.command.includes(sep)
    ? resolve(config.cwd, config.command) : config.command;
  return { ...config, command, cwd };
}

// Local metadata only. Never forward stderr, credentials or the complete handshake.
export async function probeModels(config: ProcessConfig, args: string[], input = "", env: NodeJS.ProcessEnv = {}) {
  const result = promisify(execFile)(config.command, args, {
    cwd: config.cwd, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
    env: { ...launchEnvironment(config), ...env, PASA_MANAGED: "1" },
  });
  result.child.stdin?.on("error", () => {}).end(input);
  return (await result).stdout;
}

export interface Request {
  id: string;
  resume: boolean;
  text: string;
  options: RuntimeSessionOptions;
  signal: AbortSignal;
  emit(event: Extract<RuntimeEvent, { type: "tool" | "usage" }>): void;
}

export function usage(request: Request, input: unknown, output: unknown, cached: unknown, cost?: unknown) {
  const entries = Object.entries({
    inputTokens: input, outputTokens: output, cachedInputTokens: cached, costUSD: cost,
  }).filter(([key, value]) => typeof value === "number" && value >= 0
    && (key === "costUSD" ? Number.isFinite(value) : Number.isSafeInteger(value)));
  if (entries.length) request.emit({ type: "usage", usage: Object.fromEntries(entries) });
}

/** Each turn owns one request. A runtime may retain a process for the main session. */
export function provideProcess(
  ctx: PluginContext, id: string, config: ProcessConfig,
  execute: (request: Request) => Promise<string>,
  resumeScopeFor = (cwd: string) => `${id}:${cwd}`,
  main?: Pick<RuntimeProvider, "releaseMain" | "mainProcess" | "workspace">,
) {
  const sessions = new Map<string, RuntimeSession>();
  let stopped = false;
  ctx.onDispose(async () => {
    stopped = true;
    await Promise.all([...sessions.values()].map(session => session.close()));
    await main?.releaseMain?.();
  });

  async function open(previous?: string, options: RuntimeSessionOptions = {}): Promise<RuntimeSession> {
    if (stopped) throw new RuntimeUnavailableError("Runtime stopped");
    if (config.textOnly && (previous !== undefined || !options.ephemeral || options.tools !== "none" ||
        options.workspaceWrite || options.cwd !== undefined)) throw new TypeError("Expected an isolated text session");
    if (options.ephemeral && (previous !== undefined || options.keepAlive)) throw new TypeError("Expected a fresh ephemeral session");
    const selection = runtimeSelection(options, config);
    const selected = { ...options, ...selection };
    const sessionId = previous ?? randomUUID();
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId)) throw new Error("Invalid session ID");
    if (sessions.has(sessionId)) throw new Error("Session already open");
    let resume = previous !== undefined;
    let closed = false;
    let active: AbortController | undefined;
    let pending: Promise<void> | undefined;

    async function interrupt() {
      active?.abort();
      await pending;
    }

    const session: RuntimeSession = {
      id: sessionId, selection,
      async *send(turn, signal) {
        if (closed) throw new Error("Session closed");
        if (resume && options.ephemeral) throw new Error("Ephemeral session already used");
        if (active) throw new Error("Session busy");
        if (signal?.aborted) {
          yield { type: "interrupted" };
          return;
        }
        const controller = active = new AbortController();
        const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        // Drain stdout even while the caller is paused between trace events.
        const events = new PassThrough({ objectMode: true });
        let answer: string | undefined;
        pending = execute({
          id: sessionId, resume, options: selected, signal: stop, text: turn.text,
          emit: event => { events.write(event); },
        }).then(text => {
          resume = true;
          answer = text;
          events.end();
        }, error => {
          if (stop.aborted) events.end();
          else events.destroy(error);
        });
        try {
          for await (const event of events) {
            if (stop.aborted) break;
            yield event;
          }
          if (!stop.aborted && answer !== undefined) yield { type: "text", text: answer };
          if (stop.aborted) yield { type: "interrupted" };
          else if (answer !== undefined) yield { type: "completed", finalAnswer: answer };
          else throw new Error("Missing runtime result");
        } finally {
          await interrupt();
          active = undefined;
        }
      },
      interrupt,
      async close() {
        if (closed) return;
        closed = true;
        await interrupt();
        sessions.delete(sessionId);
      },
    };
    sessions.set(sessionId, session);
    return session;
  }

  ctx.provide(runtimeProviderKey, {
    id, ...(!config.textOnly && { cwd: config.cwd, resumeScope: resumeScopeFor(config.cwd), resumeScopeFor, resume: open }),
    async detect() {
      if (stopped) return null;
      try {
        await promisify(execFile)(config.command, ["--version"], {
          cwd: config.cwd, timeout: 10_000, ...(config.environmentKeys && { env: launchEnvironment(config, true) }),
        });
        return { interrupt: true, resume: !config.textOnly };
      } catch {
        return null;
      }
    },
    open: options => open(undefined, options),
    ...main,
  });
}

/** A cancelled CLI gets a brief window to flush its own session. Never relay raw diagnostics. */
export async function runLines<Frame extends object>(
  config: ProcessConfig, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal,
  start: (stdin: Writable, pid: number | undefined) => void,
  receive: (frame: Frame, stdin: Writable) => void,
) {
  signal.throwIfAborted();
  const child = spawn(config.command, args, {
    cwd: config.cwd, env: { ...launchEnvironment(config), ...env, PASA_MANAGED: "1" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exit = new Promise<number | null>(resolve => {
    child.once("close", resolve);
    child.once("error", () => resolve(null));
  });
  child.stdin.on("error", () => child.kill());
  let deadline: NodeJS.Timeout | undefined;
  function stop() {
    if (child.exitCode === null && !deadline) {
      child.kill();
      deadline = setTimeout(() => child.kill("SIGKILL"), 1_500).unref();
    }
  }
  signal.addEventListener("abort", stop, { once: true });
  try {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    start(child.stdin, child.pid);
    for await (const line of lines) {
      if (signal.aborted) break;
      if (!line.trim()) continue;
      let frame: unknown;
      try { frame = JSON.parse(line); } catch { throw new Error("Invalid runtime JSON"); }
      if (!frame || typeof frame !== "object") throw new Error("Invalid runtime frame");
      receive(frame as Frame, child.stdin);
    }
    const code = await exit;
    if (code === null) throw new RuntimeUnavailableError("Runtime process interrupted");
    if (code !== 0) throw new Error(`Runtime exited with status ${code}`);
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    await exit;
    clearTimeout(deadline);
  }
}
