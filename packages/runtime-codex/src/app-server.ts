import { spawn } from "node:child_process";
import { EventEmitter, on } from "node:events";
import { createInterface } from "node:readline";
import { RuntimeUnavailableError } from "@pasa/types";

class ConnectionClosed extends RuntimeUnavailableError {}

// Ctrl+C can reach both processes while an interrupt or unsubscribe is in flight.
// Only plugin disposal can consider an already lost connection released.
export function ignoreDisconnectOnShutdown(error: unknown) {
  if (!(error instanceof ConnectionClosed)) throw error;
}

interface Turn {
  id: string;
  status: string;
  error?: { message: string };
}

interface Notification {
  method: string;
  params: {
    threadId: string;
    turnId?: string;
    turn?: Turn;
    delta?: string;
    item?: { type: string; phase?: string; text?: string; status?: string; id?: string; tool?: string };
    tokenUsage?: { last?: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } };
  };
}

interface Result {
  config?: { mcp_servers?: Record<string, unknown> };
  thread?: { id: string; ephemeral?: boolean; forkedFromId?: string | null };
  data?: {
    model: string; displayName?: string; hidden?: boolean; isDefault?: boolean; defaultReasoningEffort?: string;
    supportedReasoningEfforts?: { reasoningEffort: string }[];
  }[];
  nextCursor?: string | null;
  turn?: Turn;
  cwd?: string;
  instructionSources?: string[];
  runtimeWorkspaceRoots?: string[];
  isolatedDynamicTools?: boolean;
  sandbox?: { type: string; networkAccess?: boolean; writableRoots?: string[] };
  approvalPolicy?: string;
}

export class AppServer {
  private readonly child;
  private readonly exited: Promise<void>;
  private readonly notifications = new EventEmitter().setMaxListeners(0);
  private readonly pending = new Map<number, {
    resolve(result: Result): void;
    reject(error: Error): void;
  }>();
  private nextId = 1;
  private failure?: RuntimeUnavailableError;

  constructor(command: string, cwd: string, options?: { env: NodeJS.ProcessEnv; args: string[] }) {
    const child = this.child = spawn(command, ["app-server", "--stdio", ...(options?.args ?? [])], {
      cwd, env: { ...(options?.env ?? process.env), PASA_MANAGED: "1" }, stdio: ["pipe", "pipe", "ignore"],
    });
    this.exited = new Promise((resolve) => {
      child.once("close", (code, signal) => {
        this.fail(new Error(`Codex app-server exited (${signal ?? code})`), ConnectionClosed);
        resolve();
      });
    });
    const disconnect = (error: Error) => this.fail(error, ConnectionClosed);
    child.on("error", disconnect);
    child.stdin.on("error", disconnect);
    const lines = createInterface({ input: child.stdout });
    lines.on("error", disconnect);
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (!message.method) {
          const request = this.pending.get(message.id);
          if (message.error) request?.reject(new Error(message.error.message));
          else request?.resolve(message.result);
        } else if (message.id !== undefined) {
          this.write({ id: message.id, error: { code: -32601, message: "Unsupported server request" } });
        } else if (message.params?.threadId) {
          this.notifications.emit(message.params.threadId, message);
        }
      } catch (cause) {
        this.fail(new Error("Invalid Codex app-server response", { cause }));
      }
    });
  }

  get available(): boolean {
    return !this.failure;
  }

  async initialize(experimentalApi = false): Promise<void> {
    await this.request("initialize", {
      clientInfo: { name: "pasa", version: "0.1.0" },
      ...(experimentalApi && { capabilities: { experimentalApi } }),
    });
    this.write({ method: "initialized" });
  }

  // An empty mcp_servers table is merged with local settings. Override each
  // entry explicitly and never copy launcher arguments or secrets into a turn.
  async disableMcp(cwd: string) {
    const { config } = await this.request("config/read", { cwd, includeLayers: false });
    if (!config) throw new Error("Cannot read Codex tool configuration");
    return Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map(name => [name, { enabled: false }]));
  }

  async request(method: string, params: object): Promise<Result> {
    if (this.failure) throw this.failure;
    const id = this.nextId++;
    const timer = setTimeout(() => this.fail(new Error(`Codex ${method} timed out`)), 30_000);
    try {
      return await new Promise<Result>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.write({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  watch(threadId: string, signal: AbortSignal): AsyncIterableIterator<[Notification]> {
    if (this.failure) throw this.failure;
    return on(this.notifications, threadId, { signal }) as AsyncIterableIterator<[Notification]>;
  }

  private write(message: object): void {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private fail(cause: Error, Failure = RuntimeUnavailableError): void {
    if (this.failure) return;
    const error = new Failure(cause.message, { cause });
    this.failure = error;
    for (const request of this.pending.values()) request.reject(error);
    if (this.notifications.listenerCount("error")) this.notifications.emit("error", error);
    this.child.stdin.end();
  }

  async close(): Promise<void> {
    this.fail(new Error("Codex app-server stopped"));
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 2_000);
    try {
      await this.exited;
    } finally {
      clearTimeout(timer);
    }
  }
}
