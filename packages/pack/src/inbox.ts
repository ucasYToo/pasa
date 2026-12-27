import { createHash } from "node:crypto";
import type { MeshAccess } from "./access.js";
import { check, PackError, type Frame } from "./wire.js";
import { mode, policyOf } from "./policy.js";
import { approvalDeadline, token, unlimited, validAt, type Grant, type Ledger, type Task } from "./store.js";

export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const validKey = (key: unknown): key is string => typeof key === "string" && /^[0-9a-f]{32}$/.test(key);
export const validJob = (id: unknown): id is string => typeof id === "string" && /^j[1-9]\d{0,14}$/.test(id);
const active = (t: Task) => ["running", "interrupted", "reviewing", "pending"].includes(t.status);
const timedOut = (t: Task) => t.status === "pending" && (t.approvalExpiresAt ?? 0) <= Date.now();
type Run = { task: Task; abort: AbortController; done: Promise<void> };

const defaults = {
  pendingPerNode: 8, pendingTotal: 32,
  activePerNode: 1, activeTotal: 2,
  perMinutePerNode: 24, perMinuteTotal: 64,
};
export type InboxLimits = Partial<typeof defaults>;

export function readLimits(value: unknown = {}) {
  const invalid = new TypeError("Mesh limits (PASA_MESH_LIMITS) must be an object of positive integer limits.");
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { throw invalid; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid;
  for (const [key, n] of Object.entries(value)) {
    if (!Object.hasOwn(defaults, key) || !Number.isSafeInteger(n) || n < 1) throw invalid;
  }
  return { ...defaults, ...value };
}

export class Inbox {
  private runs = new Map<string, Run>();
  constructor(private db: Ledger, private access: MeshAccess, private limits = defaults) {}

  handle(grant: Grant, packet: Frame): Frame {
    const { op, key: submitted, goal, traceId, jobId } = packet;
    check(validKey(submitted) && validJob(jobId) && typeof traceId === "string" && /^[0-9a-f-]{36}$/.test(traceId));
    // Only the issuing node chooses the capability. There is no path, runtime or tool parameter.
    const { capability, workerName } = grant;
    check(packet.capability === capability, "denied");
    check(Object.keys(packet).every(k => ["op", "key", "nodeId", "jobId", "traceId", "goal", "capability"].includes(k)));
    // Scope the directory and receipt to the grant, including for caller-supplied IDs.
    const key = digest(grant.id + ":" + submitted).slice(0, 32);
    const prior = this.db.task(key);
    if (prior) check(prior.direction === "in" && prior.grantId === grant.id && prior.remoteJobId === jobId
      && prior.traceId === traceId, "denied");
    if (prior && timedOut(prior)) this.stop(prior, "expired");
    if (op === "cancel") {
      if (prior && active(prior)) this.stop(prior, "cancelled");
      // Cancel arriving before submit is a tombstone, not a window to restart.
      if (!prior) {
        check(mode(grant) !== "deny", "rejected");
        check(grant.remaining === unlimited || grant.remaining > 0, "quota");
        this.checkCapacity(grant, "cancel");
        this.db.create({ direction: "in", capability, ...(workerName && { workerName }), key, name: grant.name, grantId: grant.id,
          traceId, remoteJobId: jobId, nodeId: grant.nodeId!, receivedAt: Date.now(), status: "cancelled", updatedAt: Date.now() }, "", grant);
      }
      return { status: this.db.task(key)!.status };
    }
    check(op === "submit" || op === "status");
    if (op === "submit") {
      check(typeof goal === "string" && goal.trim() && goal.length <= 8000 && !goal.includes("\0"));
      if (prior && prior.status !== "cancelled") check(this.db.matches(key, digest(goal)), "conflict");
      if (!prior || prior.status === "interrupted") {
        if (mode(grant) === "deny" || (prior && (prior.revision ?? 0) !== (grant.revision ?? 0))) {
          return { status: "rejected" };
        }
        if (!prior) check(grant.remaining === unlimited || grant.remaining > 0, "quota");
        this.checkCapacity(grant, prior ? "resume" : "new");
        const task: Task = prior ?? { direction: "in", capability, ...(workerName && { workerName }), key, name: grant.name, grantId: grant.id,
          receivedAt: Date.now(), nodeId: grant.nodeId!, revision: grant.revision ?? 0, traceId, remoteJobId: jobId, status: "running", updatedAt: Date.now() };
        task.replyMode = policyOf(grant).reply;
        task.accessMode = mode(grant);
        const decision = task.authorizedBy ? "allow" : mode(grant);
        if (decision !== "owner") this.checkSlot(task);
        if (!this.access.admit(this.access.request(grant, task, goal, AbortSignal.timeout(5000)))) return { status: "rejected" };
        if (!prior) this.db.create(task, digest(goal), grant);
        if (decision === "owner") this.pending(task, grant, goal);
        else this.run(task, goal, grant);
      }
    }
    const task = this.db.task(key);
    if (!task || task.status === "interrupted") {
      return { status: "resubmit" };
    }
    const reply = { status: task.status, jobId: task.jobId };
    if (task.status !== "succeeded") return reply;
    if ((task.revision ?? 0) !== (grant.revision ?? 0) || mode(grant) === "deny" || !this.activeMember(task)
        || task.releaseDecision !== "owner" && task.releaseDecision !== policyOf(grant).reply)
      return { status: "revoked" };
    const text = this.db.answer(key);
    if (!text || !this.access.canReply(task, text)) return { status: "unavailable" };
    return capability === "draft"
      ? { ...reply, artifact: { type: "text/plain", text, sha256: digest(text) } }
      : { ...reply, text };
  }

  private runningFor(nodeId: string) {
    return [...this.runs.values()].filter(run => run.task.nodeId === nodeId).length;
  }

  // Reserve space for a possible owner decision before any PA work or quota charge.
  // An active request can turn into a pending review at either intake or release.
  private checkCapacity(grant: Grant, kind: "new" | "resume" | "cancel") {
    const node = grant.nodeId!;
    const used = this.db.inboundUsage(node);
    const limits = this.limits;
    if (kind !== "resume") check(used.recent < limits.perMinuteTotal && used.nodeRecent < limits.perMinutePerNode, "busy");
    if (kind !== "cancel") check(used.pending + this.runs.size < limits.pendingTotal &&
      used.nodePending + this.runningFor(node) < limits.pendingPerNode, "busy");
  }

  private checkSlot(task: Task) {
    check(!this.runs.has(task.key) && this.runs.size < this.limits.activeTotal &&
      this.runningFor(task.nodeId!) < this.limits.activePerNode, "busy");
  }

  private activeMember(task: Task) {
    if (!task.workerGrantId && task.capability !== "worker") return true;
    const member = this.db.grant(task.workerGrantId ?? task.grantId);
    return !!member && member.nodeId === task.nodeId && validAt(member.expiresAt) && this.access.currentMember(member);
  }

  private pending(task: Task, grant: Grant, goal: string, proposedReply?: string) {
    task.goal = goal;
    if (proposedReply) task.proposedReply = proposedReply;
    task.approvalId = token();
    task.approvalExpiresAt = approvalDeadline(Date.now(), grant.expiresAt);
    this.db.update(task, "pending");
    if (proposedReply) this.access.release(task, "pending");
  }

  // Only the local management API reaches this method. The remote protocol
  // accepts no decision, approval ID, principal or replacement goal.
  decide(input: Frame, verify: (grant: Grant) => void) {
    check(Object.keys(input).every(k => ["op", "key", "decision", "approvalId"].includes(k)));
    check(validKey(input.key) && validKey(input.approvalId) && (input.decision === "allow" || input.decision === "reject"));
    const task = this.db.task(input.key);
    check(task?.direction === "in" && task.status === "pending" && task.approvalId === input.approvalId &&
      task.goal && this.db.matches(task.key, digest(task.goal)), "conflict");
    if (timedOut(task)) {
      this.stop(task, "expired");
      throw new PackError("expired");
    }
    const grant = this.db.grant(task.grantId);
    check(grant && validAt(grant.expiresAt) && grant.nodeId === task.nodeId && grant.capability === task.capability &&
      (grant.revision ?? 0) === task.revision && mode(grant) !== "deny" && task.replyMode === policyOf(grant).reply, "denied");
    if (input.decision === "reject") {
      if (task.proposedReply) task.releaseDecision = "rejected";
      this.db.update(task, "rejected");
      if (task.releaseDecision === "rejected") this.access.release(task, "rejected");
      return;
    }
    verify(grant);
    check(this.access.admit(this.access.request(grant, task, task.goal, AbortSignal.timeout(5000))), "denied");
    if (task.proposedReply) {
      check(task.authorizedBy && this.activeMember(task) && this.access.canReply(task, task.proposedReply), "denied");
      if (task.workerGrantId) verify(this.db.grant(task.workerGrantId)!);
      this.db.publish(task, task.proposedReply, "owner");
      this.access.release(task, "owner");
      return;
    }
    check(["pa", "owner"].includes(mode(grant)), "denied");
    this.checkSlot(task);
    task.authorizedBy = "owner";
    this.run(task, task.goal, grant);
  }

  expire() {
    for (const task of this.db.tasks(true)) {
      if (task.direction !== "in") continue;
      const grant = this.db.grant(task.grantId);
      if (!grant || (grant.revision ?? 0) !== (task.revision ?? 0)) this.stop(task, "revoked");
      else if (!validAt(grant.expiresAt) || timedOut(task)) this.stop(task, "expired");
      else if (!this.activeMember(task)) this.stop(task, "revoked");
    }
  }

  private run(task: Task, goal: string, grant: Grant) {
    const abort = new AbortController();
    const request = this.access.request(grant, task, goal, abort.signal);
    const review = !task.authorizedBy && mode(grant) === "pa";
    if (!review) task.authorizedBy ??= "allow";
    this.db.update(task, review ? "reviewing" : "running");
    // Long jobs follow the actual Worker's timeout. A grant can still expire
    // during a run, even when its lifetime exceeds a single Node timer.
    const deadline = Math.min(grant.expiresAt || Infinity, task.capability === "worker" ? Infinity : Date.now() + 900_000);
    let timeout: NodeJS.Timeout | undefined;
    const arm = () => {
      if (deadline === Infinity) return;
      const left = deadline - Date.now();
      if (left <= 0) this.stop(task, validAt(grant.expiresAt) ? "failed" : "expired");
      else timeout = setTimeout(arm, Math.min(left, 2_147_483_647));
    };
    const done = Promise.resolve().then(async () => {
      const signal = abort.signal;
      signal.throwIfAborted();
      if (review) {
        const decision = await this.access.assess(request).catch(() => "owner");
        signal.throwIfAborted();
        if (!validAt(grant.expiresAt)) return this.stop(task, "expired");
        if (decision === "reject") return this.db.update(task, "rejected");
        if (decision !== "allow") return this.pending(task, grant, goal);
        task.authorizedBy = "pa";
        this.db.update(task, "running");
      }
      const response = await this.access.deliver({
        ...request, authorizedBy: task.authorizedBy!,
        onJob: (id, workerId, permission) => {
          if (signal.aborted) return;
          const target = grant.capability === "worker" ? grant : this.db.list("grant").find(g =>
            grant.relationId && g.relationId === grant.relationId && g.capability === "worker" && g.targetId === workerId);
          check(target && (!task.workerGrantId || task.workerGrantId === target.id), "denied");
          task.workerGrantId = target.id;
          task.workerName = target.workerName!;
          task.permission = permission;
          task.jobId = id;
          this.db.update(task, "running");
        },
      });
      signal.throwIfAborted();
      const text = typeof response === "string" ? response : response.proposedReply;
      check(text.trim() && text.length <= 16000 && !text.includes("\0"), "unavailable");
      const current = this.db.grant(task.grantId);
      if (!current || current.nodeId !== task.nodeId || (current.revision ?? 0) !== task.revision ||
          policyOf(current).reply !== task.replyMode) return this.stop(task, "revoked");
      if (!validAt(grant.expiresAt)) return this.stop(task, "expired");
      if (!this.activeMember(task)) return this.stop(task, "revoked");
      // Only the pinned policy chooses the review path. A receiver's response
      // shape, evidence and the earlier admission decision never change it.
      const verdict = typeof response === "string" ? undefined : response.review;
      const decision = task.replyMode === "pa"
        ? (verdict?.requestId === task.key ? verdict.decision : "owner")
        : task.replyMode;
      // A held draft cannot leave through a different request, even after restart.
      // Compare locally without passing the other draft to the PA or a plugin.
      const copiesHeldReply = decision === "allow" && this.db.tasks(true).some(other =>
        other.key !== task.key && other.proposedReply && text.includes(other.proposedReply));
      if (decision === "reject" || copiesHeldReply || !this.access.canReply(task, text)) {
        task.releaseDecision = "rejected";
        this.db.update(task, "rejected");
        this.access.release(task, "rejected");
        return;
      }
      if (decision === "allow") {
        this.db.publish(task, text, task.replyMode);
        this.access.release(task, task.replyMode);
        return;
      }
      this.pending(task, grant, goal, text);
    }).catch(() => {
      if (!abort.signal.aborted && (task.status === "running" || task.status === "reviewing")) this.db.update(task, "failed");
    }).finally(() => {
      clearTimeout(timeout);
      this.runs.delete(task.key);
    });
    this.runs.set(task.key, { task, abort, done });
    arm();
  }

  private stop(task: Task, status: Task["status"]) {
    const run = this.runs.get(task.key);
    if (run?.abort.signal.aborted) return;
    if (task.proposedReply) {
      task.releaseDecision = "rejected";
      this.access.release(task, "rejected");
    }
    this.db.update(run?.task ?? task, status);
    run?.abort.abort(status === "interrupted" ? "shutdown" : status);
  }

  revoke(id: string) {
    for (const task of this.db.tasks(true)) {
      if (task.direction === "in" && (task.grantId === id || task.workerGrantId === id)) this.stop(task, "revoked");
    }
  }

  async close() {
    for (const { task } of this.runs.values()) this.stop(task, "interrupted");
    await Promise.all([...this.runs.values()].map(run => run.done));
  }
}
