import { RuntimeUnavailableError, toolMetadata, type RuntimeEvent, type RuntimeSelection, type RuntimeSession, type RuntimeTurn } from "@pasa/types";
import type { AppServer } from "./app-server.js";
import { codexSelection } from "./models.js";

export class CodexSession implements RuntimeSession {
  private closing?: Promise<void>;
  private cancel: (() => Promise<void>) | undefined;
  private used = false;

  constructor(
    readonly id: string,
    private readonly server: AppServer,
    private readonly release: () => void | Promise<void>,
    private readonly isolated: false | "search" | "text" | "direct" = false,
    readonly effectiveInstructions?: string,
    readonly selection: RuntimeSelection = {},
    private readonly resident = false,
    private readonly ephemeral = false,
  ) {}

  async *send(turn: RuntimeTurn, signal?: AbortSignal): AsyncIterable<RuntimeEvent> {
    if (this.closing) throw new Error("Session is closed");
    if (this.cancel) throw new Error("Session already has an active turn");
    if (this.ephemeral && this.used) throw new Error("Ephemeral session already used");
    if (signal?.aborted) {
      yield { type: "interrupted" };
      return;
    }

    this.used = true;
    const threadId = this.id;
    const selection = codexSelection(this.selection);
    // Notifications may precede the response to turn/start.
    const watching = new AbortController();
    const messages = this.server.watch(threadId, watching.signal);
    const start = this.server.request("turn/start", {
      threadId, input: [{ type: "text", text: turn.text }],
      ...(this.isolated && { environments: [] }),
      ...selection,
    });
    let ready!: () => void;
    const startedOrFailed = new Promise<void>((resolve) => { ready = resolve; });
    let activeId: string | undefined;
    let interruption: Promise<void> | undefined;

    const interrupt = async () => {
      await start;
      // Wait for turn/started, falling back to the acknowledged turn ID
      // when the server omits that notification.
      const deadline = setTimeout(ready, 1_000);
      await startedOrFailed;
      clearTimeout(deadline);
      if (activeId) await this.server.request("turn/interrupt", { threadId, turnId: activeId });
    };
    const cancel = () => {
      if (!interruption) {
        interruption = interrupt();
        // An acknowledged interrupt need not be followed by turn/completed.
        const stopWatching = () => watching.abort();
        interruption.then(stopWatching, stopWatching);
      }
      return interruption;
    };
    this.cancel = cancel;
    const onAbort = () => { void cancel(); };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const { turn: started } = await start;
      if (!started?.id) throw new Error("Codex did not return a turn ID");
      activeId = started.id;
      let finalAnswer: string | undefined;
      let searched = false;
      for await (const [{ method, params }] of messages) {
        const turnId = method.startsWith("turn/") ? params.turn?.id : params.turnId;
        if (params.threadId !== threadId || turnId !== started.id) continue;
        if (method === "turn/started") {
          ready();
        } else if ((!this.isolated || this.isolated === "direct") && method === "item/agentMessage/delta" && params.delta && !interruption) {
          yield { type: "text", text: params.delta };
        } else if (method === "thread/tokenUsage/updated" && params.tokenUsage?.last) {
          yield { type: "usage", usage: params.tokenUsage.last };
        } else if (method === "item/completed" || method === "item/started") {
          const { item } = params;
          if (this.isolated && item) {
            if (!["userMessage", "agentMessage", "reasoning", "contextCompaction"].includes(item.type)
                && !(this.isolated === "search" && item.type === "webSearch")) {
              if (this.isolated !== "search") throw new Error("Unexpected tool in isolated Codex text session");
              throw new Error("联网查询出现未经允许的工具或事件，已停止。");
            }
            if (method === "item/completed" && item.type === "webSearch"
                && (item.status === undefined || item.status === "completed")) {
              searched = true;
            }
          }
          const named = item && ["mcpToolCall", "dynamicToolCall", "collabAgentToolCall"].includes(item.type);
          if (item?.id && (named || ["commandExecution", "webSearch", "fileChange", "imageView", "imageGeneration"].includes(item.type))) {
            yield { type: "tool", id: item.id, ...toolMetadata(named ? item.tool : item.type), phase: method === "item/started" ? "started"
              : item.status === "failed" || item.status === "declined" ? "failed" : "completed" };
          }
          if (method === "item/completed" && item?.type === "agentMessage" && item.phase === "final_answer" && typeof item.text === "string") {
            finalAnswer = item.text;
          }
        } else if (method === "turn/completed") {
          activeId = undefined;
          ready();
          const status = params.turn?.status;
          if (status !== "completed" && status !== "interrupted") {
            throw new Error(params.turn?.error?.message ?? `Codex turn ended with status ${status}`);
          }
          if (this.isolated === "text" && status === "completed" && !finalAnswer?.trim()) {
            throw new Error("Missing isolated Codex reply");
          }
          if (this.isolated === "search" && status === "completed" && (!searched || !finalAnswer?.trim())) {
            throw new Error("Codex 未完成公开检索或未返回最终答复。");
          }
          if (status === "completed" && finalAnswer !== undefined) yield { type: status, finalAnswer };
          else yield { type: status };
          return;
        }
      }
    } catch (error) {
      // A lost one-shot search process cannot interrupt other queued Workers.
      if (this.isolated === "search" && error instanceof RuntimeUnavailableError) {
        throw new Error("本次联网查询连接中断，未能核实结果。");
      }
      if (!watching.signal.aborted || !(error instanceof Error) || error.name !== "AbortError") throw error;
      await interruption;
      yield { type: "interrupted" };
    } finally {
      ready();
      signal?.removeEventListener("abort", onAbort);
      await messages.return?.();
      this.cancel = undefined;
      if (activeId && !interruption && this.server.available) await cancel();
    }
  }

  async interrupt(): Promise<void> {
    await this.cancel?.();
  }

  close(): Promise<void> {
    return this.closing ??= this.unsubscribe();
  }

  private async unsubscribe(): Promise<void> {
    try {
      if (!this.server.available) return;
      await this.interrupt();
      if (!this.resident) await this.server.request("thread/unsubscribe", { threadId: this.id });
    } finally {
      await this.release();
    }
  }
}
