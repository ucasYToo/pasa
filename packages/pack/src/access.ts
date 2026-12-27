import { meshSensitive, type Job, type JobExecutor, type JobSubmission, type MeshAdmission, type MeshPort, type MeshReceiver, type MeshRequest, type MeshRelease } from "@pasa/types";
import { digest } from "./inbox.js";
import { axis, mode, policyOf } from "./policy.js";
import { validAt, type Grant, type Ledger, type Task } from "./store.js";
import type { LocalWorkers } from "./worker.js";
import { check } from "./wire.js";

/** A plugin may restrict outbound content. No credentials or mutable routes are exposed. */
export type OutboundMessage = Readonly<{
  kind: "goal" | "reply"; capability: Task["capability"]; text: string;
  nodeId: string; grantId: string; requestId: string; traceId: string;
}>;

export interface AccessPolicy {
  admit?(request: MeshRequest): boolean;
  launch?(plan: JobSubmission, request: MeshRequest): boolean;
  outbound?(message: OutboundMessage): boolean;
}

export function permitsOutbound(task: Task, text: string, policy?: AccessPolicy) {
  if (!task.nodeId) return false;
  try {
    return !policy?.outbound || policy.outbound(Object.freeze({
      kind: task.direction === "out" ? "goal" : "reply", capability: task.capability, text,
      nodeId: task.nodeId, grantId: task.grantId, requestId: task.key, traceId: task.traceId,
    })) === true;
  } catch { return false; } // Never expose plugin errors containing the payload.
}

export class MeshAccess implements MeshPort {
  private receiver?: MeshReceiver;
  private active = new Map<string, MeshAdmission>();
  constructor(private storage: () => Ledger | undefined, private local: JobExecutor,
    private workers: LocalWorkers, private pause: () => void, private policy?: AccessPolicy) {}

  attach(receiver: MeshReceiver, lifetime?: AbortSignal) {
    check(!this.receiver, "conflict");
    this.receiver = receiver;
    lifetime?.addEventListener("abort", () => {
      delete this.receiver;
      this.pause();
    }, { once: true });
  }

  get ready() { return !!this.receiver; }
  currentMember(grant: Grant) { return !this.workers.stale(grant); }
  today() { return this.storage()?.today() ?? []; }

  request(grant: Grant, task: Task, goal: string, signal: AbortSignal): MeshRequest {
    const db = this.storage()!;
    const kind = axis(grant.capability);
    const scope = kind === "dispatch" ? [grant] : grant.consultWorkers && grant.relationId
      ? db.list("grant").filter(g => g.relationId === grant.relationId && g.nodeId === grant.nodeId &&
        g.capability === "worker" && validAt(g.expiresAt) && !this.workers.stale(g)) : [];
    const workers = scope.map(g => Object.freeze({
      id: g.targetId!, name: g.workerName!,
      maxPermission: kind === "dispatch" && g.workspaceWrite ? "full" as const : "readOnly" as const,
    }));
    return Object.freeze({
      source: Object.freeze({ name: grant.name, nodeId: grant.nodeId!, requestId: task.key, kind }),
      policy: Object.freeze(policyOf(grant)), workers: Object.freeze(workers), goal, signal, traceId: task.traceId,
      ...(grant.shareKnowledge && { shareKnowledge: true as const }),
      ...(grant.capability === "draft" && { draft: true }),
    });
  }

  admit(request: MeshRequest) {
    return !this.policy?.admit || this.policy.admit(request) === true;
  }

  canReply(task: Task, text: string) {
    return !meshSensitive(text) && permitsOutbound(task, text, this.policy);
  }

  assess(request: MeshRequest) {
    check(this.receiver, "busy");
    return this.receiver.assess(request);
  }

  async deliver(request: MeshAdmission) {
    check(this.receiver && !this.active.has(request.source.requestId), "busy");
    const key = request.source.requestId;
    this.active.set(key, Object.freeze(request));
    try { return await this.receiver.receive(request); }
    finally { this.active.delete(key); }
  }

  release(task: Task, action: MeshRelease) {
    this.receiver?.release?.(task.traceId, action, task.key);
  }

  // Called before commit for immediate PA feedback, and again at actual process launch.
  // Never accept an authority, goal, target or approval from assistant-generated JSON.
  check(plan: JobSubmission, traceId: string, launching = false) {
    const source = plan.externalSource;
    const request = source && this.active.get(source.requestId);
    const db = this.storage();
    const receipt = source && db?.task(source.requestId);
    const grant = receipt && db?.grant(receipt.grantId);
    if (!db || !source || !request || !receipt || !grant || request.signal.aborted ||
        (launching && (receipt.jobId !== plan.id || receipt.permission !== plan.permission)) ||
        receipt.direction !== "in" || receipt.status !== "running" || !receipt.authorizedBy ||
        receipt.authorizedBy !== request.authorizedBy || receipt.traceId !== traceId ||
        receipt.nodeId !== source.nodeId || grant.nodeId !== source.nodeId || grant.name !== source.name ||
        axis(grant.capability) !== source.kind || !validAt(grant.expiresAt) ||
        (grant.revision ?? 0) !== (receipt.revision ?? 0) || mode(grant) === "deny" ||
        (mode(grant) === "owner" && receipt.authorizedBy !== "owner") ||
        (mode(grant) === "pa" && receipt.authorizedBy === "allow") ||
        plan.key !== "mesh:" + source.requestId || !db.matches(receipt.key, digest(plan.goal))) {
      throw new Error("外部请求未经审批、已失效或与原请求不符。");
    }
    const target = grant.capability === "worker" ? grant : grant.consultWorkers && grant.relationId
      ? db.list("grant").find(g => g.relationId === grant.relationId && g.nodeId === grant.nodeId &&
          g.capability === "worker" && g.targetId === plan.workerId) : undefined;
    if (!target || (receipt.workerGrantId && receipt.workerGrantId !== target.id) ||
        !target.targetId || target.targetId !== plan.workerId || this.workers.stale(target) ||
        !validAt(target.expiresAt) || plan.continueFrom || plan.followUp || plan.runtimeOverride ||
        plan.cwd !== this.local.resolveCwd?.(target.targetId)) {
      throw new Error("权限不符，目标成员或工作目录未获授权，禁止转委托或续接其他会话。");
    }
    const allowed = request.workers.find(w => w.id === plan.workerId);
    if (!allowed || (plan.permission !== "readOnly" && !(plan.permission === "full" &&
        source.kind === "dispatch" && allowed.maxPermission === "full" && target.workspaceWrite))) {
      throw new Error("权限不符，完整权限未经审批或未开放。请用 readOnly，写入须另行提交获授权的 dispatch。");
    }
    if (launching && this.policy?.launch && this.policy.launch(Object.freeze({ ...plan }), request) !== true)
      throw new Error("启动策略拒绝了本次外部委托。");
    return request;
  }

  execute(job: Job, signal: AbortSignal, bind: Parameters<JobExecutor["execute"]>[2]) {
    check(job.externalSource && job.key && !job.retryOf, "denied");
    const plan = { ...job, key: job.key };
    const request = this.check(plan, job.traceId, true);
    const db = this.storage()!;
    const grant = db.grant(db.task(request.source.requestId)!.workerGrantId!);
    check(grant, "denied");
    const stop = AbortSignal.any([signal, request.signal]);
    const checkMeshRead = () => {
      stop.throwIfAborted();
      check(plan.permission === "readOnly", "denied");
      this.check(plan, job.traceId);
    };
    return this.local.execute({ ...job, meshNested: !!grant.meshNested, checkMeshRead }, stop, bind);
  }
}
