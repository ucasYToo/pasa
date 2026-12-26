import type { JobExecutor, JobStore, MemoryStore, RuntimeSelection, TraceEvent } from "@pasa/types";
import { consolidateWorker } from "./daily.js";
import type { ShadowInbox } from "./inbox.js";
import { isWorkerNote, type WorkerNote } from "./memory.js";
import type { SessionService } from "./session.js";
import { agentText } from "./signals.js";
import type { ExecutionTrace } from "./trace.js";

interface Handoff {
  jobs: JobStore;
  executor: JobExecutor;
  memory: MemoryStore;
  sessions: SessionService;
  selection: RuntimeSelection;
  persona: () => string;
  timeoutMs: number;
  trace: ExecutionTrace;
  parent: TraceEvent;
  inbox: ShadowInbox | undefined;
  stop: AbortSignal;
  start: number;
  end: number;
  at: Date;
  prompt: string;
  manual: boolean;
  enabled: ((id: string) => boolean) | undefined;
}

export async function workerHandoffs(o: Handoff) {
  const counts = { reviewed: 0, failed: 0 };
  const members = new Set(o.executor.workers?.filter(w =>
    !w.capabilities?.includes("web.search") && (o.enabled?.(w.id) ?? w.memoryReview !== false)).map(w => w.id));
  if (!members.size) return counts;
  const groups = new Map<string, WorkerNote[]>();
  for (const job of o.jobs.list()) {
    if (!isWorkerNote(job, o.start, o.end) || !members.has(job.workerId)) continue;
    const notes = groups.get(job.workerId) ?? [];
    notes.push(job);
    groups.set(job.workerId, notes);
  }

  for (const [id, notes] of groups) {
    o.stop.throwIfAborted();
    notes.sort((a, b) => a.updatedAt - b.updatedAt || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    const chat = o.inbox?.turn("daily", (o.manual ? "Worker 手动整理 · " : "Worker 日结 · ") + id,
      "整理 " + notes.length + " 条当天笔记");
    let span: TraceEvent | undefined;
    // A scheduled run may have no fresh notes after a manual review.
    function open() {
      if (!span) {
        span = o.trace.child(o.parent, "memory.daily", "shadow", "assistant", null);
        chat?.open(span);
      }
      return span;
    }
    let deadline = o.stop;
    try {
      const saved = await consolidateWorker(o.memory, notes, o.at, o.prompt, async text => {
        deadline = AbortSignal.any([o.stop, AbortSignal.timeout(o.timeoutMs)]);
        const answer = await agentText({
          role: "shadow",
          send: (_, signal, options) => o.sessions.runTurn(text, signal, {
            ...o.selection, ...options, tools: "none", ephemeral: true,
            instructions: o.persona() + "\n你是 Pasa 的影子。只为当前 Worker 整理记忆，严格遵守本轮 JSON 格式。不要访问其他资料。",
          }),
        }, o.trace, open(), text, deadline);
        deadline.throwIfAborted();
        return answer;
      }, o);
      if (!saved) continue;
      counts.reviewed++;
      chat?.complete();
      o.trace.end(open());
    } catch {
      counts.failed++;
      o.trace.end(open(), deadline.aborted ? "interrupted" : "failed");
      chat?.fail(deadline);
      o.stop.throwIfAborted();
      console.warn("Worker 记忆整理未完成，请查看影子轨迹。");
    }
  }
  return counts;
}
