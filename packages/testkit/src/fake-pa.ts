import type { RuntimeEvent, RuntimeTurn } from "@pasa/types";

/** Deterministic PA for the offline examples. A Worker never interprets this command. */
export function fakeDecision(turn: RuntimeTurn): RuntimeEvent | undefined {
  if (!turn.trace || !("actor" in turn.trace) || turn.trace.actor !== "pa") return;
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
