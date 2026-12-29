import type { JobSubmission } from "./state.js";

export type ExecutionPermission = "readOnly" | "full";
export type MeshMode = "deny" | "allow" | "pa" | "owner";
export type MeshReplyMode = Exclude<MeshMode, "deny">;
export type MeshPolicy = { consult: MeshMode; dispatch: MeshMode; reply: MeshReplyMode; rules?: string };
export type MeshSource = {
  readonly name: string;
  readonly nodeId: string;
  /** Receiver-derived, bound to a single authenticated capability and request. */
  readonly requestId: string;
  readonly kind: "consult" | "dispatch";
};
export interface MeshRequest {
  readonly source: MeshSource;
  readonly traceId: string;
  readonly policy: MeshPolicy;
  readonly goal: string;
  readonly workers: readonly { id: string; name: string; maxPermission: ExecutionPermission }[];
  readonly draft?: boolean;
  readonly shareKnowledge?: true;
  readonly signal: AbortSignal;
}
export interface MeshAdmission extends MeshRequest {
  readonly authorizedBy: "allow" | "owner" | "pa";
  onJob(id: string, workerId: string, permission: ExecutionPermission): void;
}
export type MeshRelease = "pending" | "rejected" | MeshReplyMode;
export interface MeshDraft {
  readonly proposedReply: string;
  /** Produced only by the receiving PA in a dedicated review of this immutable draft. */
  readonly review?: { readonly requestId: string; readonly decision: "allow" | "reject" | "owner" };
}
export interface MeshReceiver {
  release?(traceId: string, action: MeshRelease, requestId: string): void;
  assess(input: MeshRequest): Promise<"allow" | "reject" | "owner">;
  /** Only the grant selects the release mode. Both return forms carry a final answer. */
  receive(input: MeshAdmission): Promise<string | MeshDraft>;
}

/** Connection between a trusted ingress and the same resident assistant as local traffic. */
export interface MeshPort {
  attach(receiver: MeshReceiver, lifetime?: AbortSignal): void;
  today(): readonly object[];
  check(plan: JobSubmission, traceId: string): void;
}

/** Conservative shared publication filter. This never authorizes an answer on its own. */
const credential = /-----BEGIN [\w ]*PRIVATE KEY-----|(?:bearer|basic)\s+\S{6,}|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|npm_|pasa_wh_|pasa(?:hub)?1\.)[\w.-]{8,}|(?:password|passwd|secret|token|access[_-]?key|api[_-]?key|authorization|cookie|密钥|密码|令牌)["']?\s*[:=：]|:\/\/[^\s/]+:[^\s/]+@/i;
export const meshCredential = (value: string) => credential.test(value.normalize("NFKC"));

/** Explicit non-sharing labels, not a classifier for unmarked private prose. */
const noShare = /(?:^|[\[【<])\s*(?:private|secret|sensitive|confidential|internal[ -]only|do[ -]not[ -]share|no[ -]share|私密|机密|敏感|仅限内部)\s*(?:[\]】>]|:)|禁止外发|不得外传/imu;
export const meshSensitive = (value: string) => {
  const plain = value.normalize("NFKC").replace(/[\u200b-\u200f\u2066-\u2069\ufeff]/g, "");
  return meshCredential(plain) || noShare.test(plain);
};

/** Persisted routing ID, independent of a peer being available at report time. */
export const isMeshWorker = (id?: string) => /^pack\.[a-f0-9]{32}$/.test(id ?? "");

export const meshOutboundBlocked = "Mesh 已拦截任务正文，可能包含凭据、不可分享的资料或不符合本机外发规则。请去掉敏感内容，或请主人提供可分享的摘要。"
  + " / Mesh blocked this request. Remove sensitive content or ask the owner for a shareable summary.";
