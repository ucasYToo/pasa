import type { ConversationStore, RuntimeSelection } from "@pasa/types";
import { agentInstructions } from "./knowledge.js";
import type { RoleWorkspace } from "./queue.js";
import type { SessionOptions, SessionService } from "./session.js";

/** Serialize the entire decision, including durable actions and number allocation. */
export class AgentThread {
  private tail = Promise.resolve();
  private readonly key: string | undefined;
  private id: string | null;
  private active?: { controller: AbortController; signal: AbortSignal; startedAt: number };
  queued = 0;

  constructor(
    readonly role: "pa" | "shadow",
    private sessions: SessionService,
    private conversations: ConversationStore,
    private shutdown: AbortSignal,
    private instructions: () => string,
    private selection: RuntimeSelection,
    private workspace: () => RoleWorkspace | undefined,
  ) {
    const scope = sessions.resumeScope;
    this.key = scope && (role === "pa" ? scope : "shadow:" + scope);
    this.id = this.key ? conversations.get(this.key) ?? null : null;
  }

  status() {
    const process = this.sessions.mainProcess?.(this.role);
    return {
      ...(process && process.sessionId === this.id && { pid: process.pid }),
      runtimeSessionId: this.id, startedAt: this.active?.startedAt ?? null, queued: this.queued,
      canInterrupt: !!this.active && !this.active.signal.aborted,
    };
  }

  interrupt() {
    if (!this.active || this.active.signal.aborted) throw new Error("当前没有可中断的前台对话");
    this.active.controller.abort(new DOMException("已中断当前对话", "AbortError"));
  }

  run<T>(work: (signal: AbortSignal) => Promise<T>, external?: AbortSignal): Promise<T> {
    this.queued++;
    const result = this.tail.then(async () => {
      this.queued--;
      const controller = new AbortController();
      const signal = AbortSignal.any([this.shutdown, controller.signal, ...(external ? [external] : [])]);
      signal.throwIfAborted();
      this.active = { controller, signal, startedAt: Date.now() };
      try { return await work(signal); }
      finally { delete this.active; }
    });
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  idle() { return this.tail; }

  reset() {
    if (this.key) this.conversations.clear(this.key);
    this.id = null;
    return this.sessions.releaseMain?.(this.role);
  }

  /** Some harnesses retain the initial system prompt across resumes. Pass varying directions per message. */
  async send(input: string | object, signal: AbortSignal, options: Pick<SessionOptions, "onOpen" | "instructions"> = {}) {
    const workspace = this.workspace();
    if (workspace && this.role === "shadow" && typeof input === "object") {
      const question = "question" in input && typeof input.question === "string" ? input.question : undefined;
      input = { ...input, ...workspace.shadowContext(question) };
    }
    const resumeId = this.key && this.id;
    const resident = this.sessions.instructionScope === "session";
    const directive = resident && options.instructions;
    const text = typeof input === "string" ? input : directive
      ? "【内部事件】\n" + JSON.stringify(input) + "\n【本轮输出要求】\n" + directive
      : JSON.stringify(input);
    const task = (!resident || typeof input === "string") && options.instructions ? options.instructions : this.instructions();
    const instructions = [workspace?.instructions(this.role), task].filter(Boolean).join("\n");
    const events = await this.sessions.runTurn(text, signal, {
      ...this.selection, tools: "none", keepAlive: true, residentRole: this.role, instructions: agentInstructions(this.role, instructions),
      ...(resumeId && { resumeId }),
      onOpen: id => {
        this.id = id;
        if (this.key && resumeId !== id) this.conversations.set(this.key, id);
        return options.onOpen?.(id);
      },
    });
    signal.throwIfAborted();
    return events;
  }
}
