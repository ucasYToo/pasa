import { fakeDecision } from "@pasa/testkit/fake-pa";
import { randomUUID } from "node:crypto";
import { definePlugin, runtimeProviderKey, type RuntimeEvent, type RuntimeSession, type RuntimeTurn } from "@pasa/types";

// One offline exercise has an independently checkable result.
function itemCount(goal: string) {
  const list = /^(?:Count items|清点物品)[:：]\s*(.+)$/i.exec(goal)?.[1];
  if (!list) return;
  return list.split(/[,，、]/).filter(item => item.trim()).length;
}

function consult(goal: string, draft = false) {
  const count = itemCount(goal);
  const zh = /\p{Script=Han}/u.test(goal);
  if (draft && count === undefined) return;
  if (count === undefined) return zh ? "离线试用仅演示清单计数。" : "This offline demo only supports item counts.";
  return zh ? `演示完成。清单里一共有 ${count} 项。` : `Demo complete. I counted ${count} items in your list.`;
}

function reportFor(goal: string, count: number) {
  return /\p{Script=Han}/u.test(goal) ? `演示完成。清单里一共有 ${count} 项。点开轨迹可以查看派活、清点和复核过程。`
    : `Demo complete. I counted ${count} items in your list. Open Trace to see the handoff and review.`;
}

// Demonstration profiles and ephemeral Workers support one offline exercise.
// Ordinary plugin callers still get the literal echo.
function preview(turn: RuntimeTurn, lookup = false): RuntimeEvent | undefined {
  if (!turn.trace || !("actor" in turn.trace)) return;
  const actor = turn.trace.actor;
  if (actor === "worker") {
    if (lookup) {
      if (itemCount(turn.text) !== undefined)
        return { type: "completed", finalAnswer: JSON.stringify({ meshTool: "read", path: "memory/notes/mesh.md" }) };
      if (!turn.text.startsWith("{")) return;
      try {
        const { goal, meshResults } = JSON.parse(turn.text);
        const count = typeof goal === "string" && itemCount(goal);
        if (typeof count === "number" && meshResults?.length === 1)
          return { type: "completed", finalAnswer: String(count) };
      } catch { /* Unsupported offline exercise. */ }
      return;
    }
    const count = itemCount(turn.text);
    if (count !== undefined) return { type: "completed", finalAnswer: String(count) };
  }
  if (actor !== "pa" && actor !== "shadow") return;
  const body = /<user-message>([^<>]*)<\/user-message>$/.exec(turn.text)?.[1];
  if (actor === "pa" && body) {
    const zh = /\p{Script=Han}/u.test(body);
    const plan = fakeDecision(turn);
    if (plan?.type === "completed" && plan.structuredReply) return {
      type: "completed", structuredReply: { ...plan.structuredReply,
        text: zh ? "我会用模拟 Worker 演示这次派活。" : "I’ll send this to a simulated Worker so you can follow the handoff." },
    };
    return { type: "completed", finalAnswer: zh
      ? "这里是离线试用。发「/job 清点物品：苹果、橘子、葡萄」可以看看派活、复核和交付的全过程。"
      : "This is an offline preview. Try /job Count items: tea, juice, water to see dispatch, review and delivery." };
  }
  if (turn.text.startsWith("{")) {
    const data = JSON.parse(turn.text);
    if (actor === "pa" && data.webhook) return fakeDecision(turn);
    if (actor === "pa" && data.mesh?.phase) return fakeDecision(turn, consult);
    if (typeof data?.goal === "string") {
      const count = itemCount(data.goal);
      if (count !== undefined) {
        const zh = /\p{Script=Han}/u.test(data.goal);
        const report = reportFor(data.goal, count);
        // A local Worker returns a number. A paired PA returns its own reviewed answer.
        if (data.workerResult !== String(count) && data.workerResult !== report && data.workerResult !== consult(data.goal)) return;
        const text = actor === "shadow"
          ? zh ? `我核对了清单，确实有 ${count} 项。` : `I checked the list and confirmed the count of ${count}.`
          : report;
        return { type: "completed", structuredReply: { outcome: "done", text } };
      }
      if (data.workerResult !== "echo: " + data.goal) return;
      const zh = /\p{Script=Han}/u.test(data.goal);
      const text = actor === "shadow"
        ? zh ? "已核对模拟 Worker 的回显与任务内容一致。" : "The simulated Worker echoed the assigned text."
        : zh ? "演示完成。模拟 Worker 已原样返回任务内容。可以打开轨迹看每一步，实际任务尚未执行。"
          : "Demo complete. The simulated Worker echoed your request. Open Trace to see each step. No real work was performed.";
      return { type: "completed", structuredReply: { outcome: "unknown", text } };
    }
  }
  if (actor === "shadow") return { type: "completed", structuredReply: { note: "" } };
  return undefined;
}

export const echoRuntimePlugin = definePlugin({
  manifest: {
    id: "runtime-fake-echo",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    provides: { [runtimeProviderKey]: "1.0.0" },
  },
  schema: {
    parse(value = {}) {
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => k !== "demo")
          || ("demo" in value && typeof value.demo !== "boolean")) throw new TypeError("Expected a demo flag");
      return { demo: "demo" in value && value.demo === true };
    },
  },
  setup(context, { demo }) {
    const sessions = new Set<RuntimeSession>();
    let stopped = false;
    context.onDispose(async () => {
      stopped = true;
      await Promise.all([...sessions].map((session) => session.close()));
    });

    context.provide(runtimeProviderKey, {
      id: "fake-echo",
      async detect() {
        return stopped ? null : { interrupt: false, resume: false };
      },
      async open(options) {
        if (stopped) throw new Error("Echo runtime has stopped");
        let closed = false;
        let busy = false;
        const session: RuntimeSession = {
          id: randomUUID(),
          async *send(turn, signal) {
            if (closed) throw new Error("Session is closed");
            if (busy) throw new Error("Session already has an active turn");
            busy = true;
            try {
              const decision = !signal?.aborted && (demo || options?.ephemeral
                ? preview(turn, !!options?.ephemeral && options.tools === "none") : fakeDecision(turn, consult));
              if (decision) return yield decision;
              if (!signal?.aborted) yield { type: "text", text: `echo: ${turn.text}` };
              yield { type: signal?.aborted || closed ? "interrupted" : "completed" };
            } finally {
              busy = false;
            }
          },
          async close() {
            closed = true;
            sessions.delete(session);
          },
        };
        sessions.add(session);
        return session;
      },
    });
  },
});
