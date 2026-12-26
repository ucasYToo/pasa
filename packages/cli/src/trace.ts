import type { TraceEvent, TraceStore } from "@pasa/types";

function select(store: TraceStore, query: string): readonly TraceEvent[] {
  if (query.startsWith("runtime ")) return store.list({ runtime: query.slice(8).trim() });
  if (query.startsWith("session ")) return store.list({ sessionId: query.slice(8).trim() });
  if (/^j\d+$/.test(query)) {
    const traceId = store.list({ jobId: query })[0]?.traceId;
    return traceId ? store.list({ traceId }) : [];
  }
  const traceId = query || store.list().at(-1)?.traceId;
  return traceId ? store.list({ traceId }) : [];
}

export function replay(store: TraceStore, query: string): string {
  const events = select(store, query);
  if (!events.length) return "没有匹配的运行轨迹";
  const sequences = new Map(events.map((event) => [event.id, event.sequence]));
  const depth = new Map<string, number>();
  const lines: string[] = [];
  let current: string | undefined;
  for (const event of events) {
    if (current !== event.traceId) {
      current = event.traceId;
      lines.push(`Trace ${current}`);
    }
    const level = event.parentSpanId ? (depth.get(event.parentSpanId) ?? 0) + 1 : 0;
    depth.set(event.spanId, level);
    const cause = event.causationId && sequences.get(event.causationId);
    const time = new Date(event.occurredAt).toISOString();
    const duration = event.durationMs === null ? "" : `  ${event.durationMs}ms`;
    const owner = `${event.actor}/${event.plugin}  ${event.runtime ?? "unknown"}${event.jobId ? "  " + event.jobId : ""}`;
    const tool = event.operation === "tool" ? "  " + (event.toolName ?? "名称未记录") : "";
    const op = `${"  ".repeat(level)}${event.operation} ${event.phase}${tool}`;
    lines.push(`#${event.sequence} ${time}  ${op}${duration}  ${owner}${cause ? " ← #" + cause : ""}`);
    if (event.usage) {
      lines.push("    " + Object.entries(event.usage).map(([name, value]) => name + "=" + value).join("  "));
    }
    const showSession = event.phase === "started" || (event.phase === "observed" && !event.parentSpanId);
    if (event.sessionId && showSession) {
      lines.push(`    session ${event.sessionId}`);
    }
  }
  return lines.join("\n");
}
