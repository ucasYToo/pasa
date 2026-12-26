import { fakeDecision } from "@pasa/testkit/fake-pa";
import { randomUUID } from "node:crypto";
import { definePlugin, runtimeProviderKey, type RuntimeEvent, type RuntimeSession, type RuntimeTurn } from "@pasa/types";

// One offline exercise has an independently checkable result.
function itemCount(goal: string) {
  const list = /^(?:Count items|清点物品)[:：]\s*(.+)$/i.exec(goal)?.[1];
  if (!list) return;
  return list.split(/[,，、]/).filter(item => item.trim()).length;
}

// Only the temporary preview opts in. Keep the literal echo contract for
// ordinary plugin users, and never show the host envelope as a chat message.
function preview(turn: RuntimeTurn): RuntimeEvent | undefined {
  if (!turn.trace || !("actor" in turn.trace)) return;
  const actor = turn.trace.actor;
  if (actor === "worker") {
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
    if (typeof data?.goal === "string") {
      const count = itemCount(data.goal);
      if (count !== undefined && data.workerResult === String(count)) {
        const zh = /\p{Script=Han}/u.test(data.goal);
        const text = actor === "shadow"
          ? zh ? `我核对了清单，确实有 ${count} 项。` : `I checked the list and confirmed the count of ${count}.`
          : zh ? `演示完成。清单里一共有 ${count} 项。点开轨迹可以查看派活、清点和复核过程。`
            : `Demo complete. I counted ${count} items in your list. Open Trace to see the handoff and review.`;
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
      async open() {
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
              const decision = !signal?.aborted && (demo ? preview(turn) : fakeDecision(turn));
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
