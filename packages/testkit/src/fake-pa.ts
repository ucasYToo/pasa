import type { RuntimeEvent, RuntimeTurn } from "@pasa/types";

/** Deterministic PA for the offline examples. A Worker never interprets this command. */
export function fakeDecision(turn: RuntimeTurn, consult?: (goal: string, draft: boolean) => string | undefined): RuntimeEvent | undefined {
  if (!turn.trace || !("actor" in turn.trace) || turn.trace.actor !== "pa") return;
  if (turn.text.startsWith("{")) {
    let data;
    try { data = JSON.parse(turn.text); } catch { return; }
    const { mesh, goal, header } = data;
    // Demonstrate a PA decision using only the locally configured preset.
    if (data.webhook && typeof data.preset === "string") {
      const target = data.webhook.workerId;
      const number = /从 (\d+) 开始依次编号/.exec(header)?.[1];
      if (number && target && /^(Count items|清点物品)[:：]/i.test(data.preset)) return {
        type: "completed", structuredReply: { version: 2, text: "Simulated webhook delegation.",
          jobs: [{ id: Number(number), workerId: target, permission: "readOnly", goal: data.preset }] },
      };
      return { type: "completed", finalAnswer: /\p{Script=Han}/u.test(data.preset)
        ? "离线演示已收到 Webhook，未执行实际操作。" : "Offline demo received the webhook. No real action was taken." };
    }
    if (mesh?.phase === "assess") return { type: "completed", structuredReply: { decision: "owner" } };
    if (mesh?.phase !== "request" || typeof goal !== "string") return;
    if (mesh.source?.kind === "consult") {
      const finalAnswer = consult?.(goal, mesh.draft === true);
      // Never echo policy text or export an unsupported demo request as an artifact.
      return finalAnswer ? { type: "completed", finalAnswer } : { type: "interrupted" };
    }
    const next = /从 (\d+) 开始依次编号/.exec(header);
    const workerId = mesh.workers?.[0]?.id;
    if (!next || !workerId || mesh.source?.kind !== "dispatch") return { type: "interrupted" };
    return { type: "completed", structuredReply: {
      version: 2, text: "Simulated delegation.",
      jobs: [{ id: Number(next[1]), goal, workerId, permission: "readOnly" }],
    } };
  }
  const body = /\n<user-message>([^<>]*)<\/user-message>$/.exec(turn.text)?.[1];
  if (!body) return;
  const request = /^\/job (?:--worker (\S+) )?([\s\S]+)$/.exec(
    body.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
  );
  const next = /从 (\d+) 开始依次编号/.exec(turn.text);
  if (!request || !next) return;
  const [, workerId, goal] = request;
  return { type: "completed", structuredReply: {
    version: 2, text: "我接下了，有结果就来告诉你。",
    jobs: [{ id: Number(next[1]), goal, ...(workerId && { workerId }) }],
  } };
}
