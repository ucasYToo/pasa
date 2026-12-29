import type { TraceEvent } from "@pasa/types";

interface ShadowTurn {
  traceId: string;
  spanId: string;
  at: number;
  kind: "observe" | "consult" | "start" | "review" | "heartbeat" | "daily";
  header: string;
  input: string;
  jobId?: string;
  status: "running" | "completed" | "failed" | "interrupted";
  finishedAt?: number;
  output?: string;
  quiet?: boolean;
  important?: boolean;
  note?: string;
}

// Some runtimes can echo the entire internal event as a plain-text reply.
// Never use that packet as a chat bubble or note.
const internalEvent = /【(?:内部事件|本轮输出要求)】|"(?:evidence|recent|snapshot|notes|shared|workerResult)"\s*:/i;

export function shadowResponse(kind: ShadowTurn["kind"], text: string, note = "") {
  const row: Pick<ShadowTurn, "important" | "quiet" | "output" | "note"> = {};
  const output = text.replace(/^\[(?:!important|quiet)\]\s*/, "").trim();
  if (text.startsWith("[!important]")) row.important = true;
  else if (text.startsWith("[quiet]") || kind === "start" || kind === "heartbeat" || (kind === "observe" && !output)) row.quiet = true;
  if (output && !internalEvent.test(output)) row.output = output;
  if (note.trim() && !internalEvent.test(note)) row.note = note.trim();
  return row;
}

interface PAInput {
  traceId: string;
  spanId: string;
  kind: "schedule" | "brief" | "mesh" | "webhook";
  mesh?: {
    requestId: string;
    nodeId?: string;
    type: "consult" | "dispatch";
    phase: "assess" | "request" | "release";
    decision?: "allow" | "reject" | "owner";
    reply?: string;
    error?: string;
  };
  text: string;
  name?: string;
  notification?: "auto" | "always" | "quiet";
}
type Role = "user" | "pa" | "worker" | "shadow";
const maxTurns = 300, maxInputs = 100, maxNotes = 50;
interface Entry {
  role: Role;
  traceId: string;
  text: string;
  at: number;
  command: boolean;
}

/** Synchronous fan-out after channel admission. Text stays in this instance's memory. */
export class ShadowInbox {
  // A read-only projection, separate from the context and counters used by PA.
  // Callers select the message before injecting memory, evidence and instructions.
  private readonly turns: ShadowTurn[] = [];

  turn(kind: ShadowTurn["kind"], header: string, input: string) {
    let row: ShadowTurn | undefined;
    const finish = (status: "completed" | "failed" | "interrupted", text = "", note = "") => {
      if (!row || row.status !== "running") return;
      row.finishedAt = Date.now();
      row.status = status;
      if (status === "completed") Object.assign(row, shadowResponse(kind, text, note));
      this.refresh?.();
    };
    return {
      open: ({ traceId, spanId, occurredAt, jobId }: TraceEvent) => {
        row = { traceId, spanId, at: occurredAt, kind, header, input, status: "running", ...(jobId && { jobId }) };
        this.turns.push(row);
        if (this.turns.length > maxTurns) this.turns.shift();
        this.refresh?.();
      },
      complete: (text?: string, note?: string) => finish("completed", text, note),
      fail: (signal: AbortSignal) => finish(signal.aborted ? "interrupted" : "failed"),
    };
  }

  private readonly paInputs: PAInput[] = [];
  input(item: PAInput) {
    const existing = this.paInputs.findIndex(input => input.spanId === item.spanId);
    if (existing >= 0) this.paInputs[existing] = item;
    else this.paInputs.push(item);
    if (this.paInputs.length > maxInputs) this.paInputs.shift();
    this.refresh?.();
  }

  private readonly entries: Entry[] = [];
  private readonly notes = new Map<string, Omit<Entry, "role" | "command">>();
  private readonly byRole = { user: 0, pa: 0, worker: 0, shadow: 0 };
  private generation = 0;
  private pending = new Set<Promise<void>>();

  // Reloads retain the console projection only. Never seed exchange(), recent()
  // or note() from rows shown in an earlier host.
  private previousNotes: Omit<Entry, "role" | "command">[] = [];
  private previousAt: number | null = null;

  constructor(private readonly refresh?: () => void, previous?: ReturnType<ShadowInbox["snapshot"]>) {
    if (!previous) return;
    this.turns.push(...previous.shadowTurns.slice(-maxTurns));
    this.paInputs.push(...previous.paInputs.slice(-maxInputs));
    this.previousNotes = previous.shadowNotes.slice(-maxNotes);
    this.previousAt = previous.shadowInbox.lastAt;
    Object.assign(this.byRole, previous.shadowInbox.byRole);
  }

  receive(role: Role, traceId: string, text: string) {
    this.byRole[role]++;
    const command = role === "user" ? text.trimStart().startsWith("/")
      : role === "pa" && this.entries.some(e => e.traceId === traceId && e.command);
    this.entries.push({ role, traceId, text, at: Date.now(), command });
    if (this.entries.length > 300) this.entries.shift();
    this.refresh?.();
  }

  privateConversation(visitor: string, repeated: (requestId: string) => boolean) {
    const messages = this.entries.slice(-50).filter(e => e.role === "user" || e.role === "pa").map(e => e.text);
    for (const m of this.paInputs) {
      if (m.mesh?.nodeId && m.mesh.nodeId !== visitor && m.mesh.reply && !repeated(m.mesh.requestId)) messages.push(m.mesh.reply);
    }
    return messages;
  }

  exchange(traceId: string) {
    return this.entries.filter(e => e.traceId === traceId && (e.role === "user" || e.role === "pa"))
      .map(e => ({ role: e.role, text: e.text.slice(0, 2000) }));
  }

  recent(traceId: string) {
    // Queued turns may already be in the inbox. Do not let a later request change this one.
    const index = this.entries.findIndex(e => e.role === "user" && e.traceId === traceId);
    if (index < 0) return [];
    return this.entries.slice(Math.max(0, index - 10), index).filter(e => !e.command)
      .map(e => ({ role: e.role, text: e.text.slice(0, 800) }));
  }

  newConversation() {
    this.generation++;
    this.entries.length = 0;
    this.paInputs.length = 0;
    this.notes.clear();
    this.previousNotes.length = 0;
    this.previousAt = null;
  }

  observe(traceId: string, work: Promise<string>, urgent?: (text: string) => Promise<void>) {
    const generation = this.generation;
    const task = work.then(text => {
      if (!text || this.generation !== generation) return;
      const important = text.startsWith("[!important]");
      if (important) text = text.slice(12).trim();
      if (!text) return;
      this.notes.set(traceId, { traceId, text, at: Date.now() });
      if (this.previousNotes.length + this.notes.size > maxNotes) {
        if (this.previousNotes.length) this.previousNotes.shift();
        else this.notes.delete(this.notes.keys().next().value!);
      }
      if (important) return urgent?.(text);
      return;
    }).catch(() => console.warn("本轮影子观察未完成")).finally(() => { this.pending.delete(task); this.refresh?.(); });
    this.pending.add(task);
  }

  note(traceId: string) {
    return this.notes.get(traceId)?.text;
  }

  snapshot() {
    return {
      shadowTurns: this.turns.map(turn => ({ ...turn })),
      paInputs: [...this.paInputs],
      shadowInbox: {
        received: Object.values(this.byRole).reduce((sum, count) => sum + count, 0),
        lastAt: this.entries.at(-1)?.at ?? this.previousAt, byRole: { ...this.byRole }, active: this.pending.size,
      },
      shadowNotes: [...this.previousNotes, ...this.notes.values()],
    };
  }

  async idle() {
    await Promise.all(this.pending);
  }
}
