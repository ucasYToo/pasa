import { existsSync } from "node:fs";
import { join } from "node:path";
import { createServiceKey, definePlugin, jobExecutorKey, jobStoreKey, meshPendingEvent, type JobExecutor, type JobStore } from "@pasa/types";
import { HubClient } from "./hub-client.js";
import { parseHubCode } from "./hub-code.js";
export { hubCode } from "./hub-code.js";
export { startHub } from "./hub-server.js";
import { startDiscovery, tailnet } from "./discovery.js";
import { digest, Inbox, readLimits, validKey, type InboxLimits } from "./inbox.js";
export type { InboxLimits } from "./inbox.js";
import { axis, mode, policyOf, publicPolicy, readPolicy, singleLane } from "./policy.js";
export type { Policy, Permission } from "./policy.js";
import { MeshAccess, type AccessPolicy } from "./access.js";
export type { AccessPolicy, OutboundMessage } from "./access.js";
import { Outbox, router } from "./outbox.js";
import { LocalWorkers, maxTargets, workerName } from "./worker.js";
import { initial, Ledger, token, secret, unlimited, validAt, type Grant, type Peer, type NodeConfig, type Route, type Task } from "./store.js";
import { acceptStream, addresses, check, exchange, listen, privateIP, PackError, type Destination, type Frame } from "./wire.js";

export const packExecutorKey = createServiceKey<JobExecutor>("pasa.pack.executor");
export type PendingApproval = {
  key: string; approvalId: string; expiresAt: number; nodeId: string; name: string;
  capability: Task["capability"]; goal: string; proposedReply?: string; worker?: string;
  maxPermission: "readOnly" | "full"; revision: number;
};
export const packKey = createServiceKey<{
  approvals(): PendingApproval[];
  onPending(refresh: () => void): () => void;
  snapshot(): object;
  club(): object;
  names(): Record<string, string>;
  workerIds(): string[];
  pendingCount(): number;
  act(input: unknown): Promise<object>;
}>("pasa.pack");

type Options = {
  directory: string;
  runtime?: string;
  limits?: InboxLimits;
  policy?: AccessPolicy;
  receive?: boolean;
};
function validName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 48 && !/[\x00-\x1f\x7f-\x9f]/.test(value);
}
function validSecret(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{43}$/.test(value);
}
function port(value: unknown) {
  check(typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 65535);
  return value;
}
function invitation(value: unknown): Route {
  check(typeof value === "string" && /^pasa1\.[\w-]{1,1024}$/.test(value));
  let code: Frame;
  try { code = JSON.parse(Buffer.from(value.slice(6), "base64url").toString()); }
  catch { throw new PackError("invalid"); }
  check(code && validKey(code.id) && validSecret(code.secret) && validKey(code.nodeId));
  const { id, secret, nodeId, hubId, host } = code;
  if (hubId !== undefined) {
    check(validKey(hubId) && host === undefined && code.port === undefined);
    return { id, secret, nodeId, hubId };
  }
  check(privateIP(host));
  return { id, secret, nodeId, host, port: port(code.port) };
}

class PackNode {
  private cfg = initial();
  private hub: HubClient | undefined;
  private service?: { db: Ledger; inbox: Inbox; outbox: Outbox };
  private listener: Awaited<ReturnType<typeof listen>> | undefined;
  private discovery: Awaited<ReturnType<typeof startDiscovery>> | undefined;
  private interval: NodeJS.Timeout | undefined;
  private seen = new Map<string, number>();
  private polling?: { controller: AbortController; done: Promise<void> };
  private error: string | undefined;
  private changing = false;
  private closing = false;
  private adminTask: Promise<object> | undefined;
  private workers: LocalWorkers;
  private access: MeshAccess;
  private readonly limits;
  private get receiving() { return this.options.receive !== false && this.access.ready; }
  constructor(private options: Options, private jobs: JobStore, private local: JobExecutor,
    private changed: (count: number) => void) {
    this.limits = readLimits(options.limits ?? process.env.PASA_MESH_LIMITS);
    this.workers = new LocalWorkers(local, options.runtime);
    this.access = new MeshAccess(() => this.service?.db, local, this.workers, () => { void this.service?.inbox.close(); }, options.policy);
  }

  private get storage() {
    if (!this.service) {
      const db = new Ledger(this.options.directory, this.changed);
      this.cfg = db.config() ?? this.cfg;
      const inbox = new Inbox(db, this.access, this.limits);
      this.service = { db, inbox, outbox: new Outbox(db, this.jobs, () => !!this.listener,
        (peer, frame, signal) => this.request(peer, frame, signal), this.options.policy) };
      for (const task of db.tasks(true)) {
        if (task.status === "running" || task.status === "reviewing") db.update(task, "interrupted");
      }
    }
    return this.service;
  }

  executor() { return router(this.local, this.access, () => this.listener ? this.service : undefined); }

  async start() {
    if (!existsSync(join(this.options.directory, "pack.sqlite"))) return;
    const cfg = this.storage.db.config();
    if (cfg?.enabled) {
      try { await this.enable(cfg); }
      catch { this.error = "unavailable"; }
    }
  }

  // Pin the route when pairing. Losing a registry never changes a grant to direct.
  private async request(to: Route, packet: Frame, signal?: AbortSignal) {
    if (to.hubId === undefined) return exchange(to, packet, signal);
    check(this.hub && this.hub.id === to.hubId, "offline");
    return this.hub.exchange(to, packet, signal);
  }

  private lookup(id: string, hubId?: string, from?: string) {
    if (!validKey(id)) return;
    const grant = this.storage.db.grant(id);
    if (!grant || grant.hubId !== hubId || (from && grant.nodeId && grant.nodeId !== from)) return;
    return grant;
  }

  private client(endpoint: Destination) {
    return new HubClient(endpoint, this.cfg, (from, stream) => {
      acceptStream(stream, id => this.lookup(id, endpoint.id, from), (grant, packet) => {
        check(this.hub?.id === endpoint.id && (packet.op !== "pair" || packet.client === from), "denied");
        return this.receive(grant.id, packet);
      });
    });
  }

  private async joinHub(code: unknown) {
    check(!this.hub, "conflict");
    const endpoint = parseHubCode(code);
    const hub = this.client(endpoint);
    try {
      await hub.connect();
      this.storage.db.setHub(endpoint);
      this.hub = hub;
      this.storage.outbox.flush();
    } catch (error) {
      hub.close();
      throw error;
    }
  }

  private receive(id: string, packet: Frame): Frame {
    const { db, inbox } = this.storage;
    const grant = db.grant(id);
    check(!this.closing && !this.changing, "busy");
    check(grant && packet.nodeId === this.cfg.nodeId, "denied");
    check(validAt(grant.expiresAt), "expired");
    check(this.receiving, "busy");
    if (packet.op === "pair") {
      check(!grant.nodeId && validKey(packet.client) && validName(packet.name), "denied");
      check(packet.client !== this.cfg.nodeId, "conflict");
      const { targets, workerName: summary, ...shared } = grant;
      const expiresAt = grant.duration ? Date.now() + grant.duration : 0;
      const owner = { name: packet.name, nodeId: packet.client, expiresAt };
      // One invitation, separate keys, quotas and revocation for each Worker.
      const includeText = !targets || grant.relationId;
      const lanes = [...(targets ?? []), ...(includeText ? [undefined] : [])];
      const links = lanes.map((target, i): Grant => {
        if (target) this.workers.verify(target);
        const capability = target ? "worker" : grant.relationId ? "consult" : grant.capability;
        return { ...shared, capability, ...target, ...owner, id: i ? token() : id, secret: secret() };
      });
      db.pair(links);
      for (const link of links) this.seen.set(link.id, Date.now());
      const exportKey = ({ id, secret, workerName, workspaceWrite, capability }: Grant) =>
        ({ id, secret, workerName, workspaceWrite, capability });
      return { nodeId: this.cfg.nodeId, name: this.cfg.name,
        policy: publicPolicy(policyOf(grant)),
        ...exportKey(links[0]!), expiresAt, ...(links.length > 1 && { additional: links.slice(1).map(exportKey) }) };
    }
    check(grant.nodeId, "denied");
    this.seen.set(grant.id, Date.now());
    if (packet.op === "info") return { capability: grant.capability, policy: publicPolicy(policyOf(grant)) };
    if (grant.capability === "worker" && packet.op === "submit") this.workers.verify(grant);
    return inbox.handle(grant, packet);
  }

  private async enable(cfg: NodeConfig) {
    const { db, outbox } = this.storage;
    check(addresses().includes(cfg.host), "unavailable");
    this.listener = await listen(cfg.host, cfg.port, id => this.lookup(id),
      (credential, request) => this.receive(credential.id, request));
    this.cfg = { ...cfg, port: this.listener.port };
    this.error = undefined;
    if (cfg.discovery) {
      try { this.discovery = await startDiscovery(this.cfg); }
      catch { this.error = "discovery"; this.cfg.discovery = false; }
    }
    const endpoint = db.hub();
    if (endpoint) {
      this.hub = this.client(endpoint);
      void this.hub.connect().catch(() => {}); // Reconnect in the background.
    }
    outbox.start();
    this.refresh();
    this.interval = setInterval(() => { outbox.flush(); this.refresh(); }, 5000);
    this.interval.unref();
  }

  // Only authenticated exchanges update presence. Discovery alone proves no trust.
  private refresh() {
    const { db, inbox } = this.storage;
    inbox.expire();
    if (this.polling) return;
    const abort = new AbortController();
    const peers = db.list("peer").filter(peer => validAt(peer.expiresAt));
    const probe = async () => {
      while (!abort.signal.aborted) {
        const peer = peers.shift();
        if (!peer) break;
        try {
          const info = await this.request(peer, { op: "info", nodeId: peer.nodeId }, abort.signal);
          if (abort.signal.aborted || !db.link(peer.id)) continue;
          check(info.capability === peer.capability);
          const policy = publicPolicy(readPolicy(info.policy));
          const updated = JSON.stringify(policy) !== JSON.stringify(policyOf(peer));
          const online = this.online(peer);
          if (updated) db.save({ ...peer, policy });
          this.seen.set(peer.id, Date.now());
          if (updated || online !== true) this.changed(db.pendingCount);
        } catch (error) {
          // A receiver on an earlier version has no info operation.
          if (!abort.signal.aborted && db.link(peer.id)) {
            const previous = this.online(peer);
            this.seen.set(peer.id, error instanceof PackError && error.errorCode === "invalid" ? Date.now() : 0);
            if (previous !== this.online(peer)) this.changed(db.pendingCount);
          }
        }
      }
    };
    const done = Promise.all(Array.from({ length: Math.min(4, peers.length) }, probe))
      .then(() => { delete this.polling; });
    this.polling = { controller: abort, done };
  }

  private async disable() {
    clearInterval(this.interval);
    this.polling?.controller.abort();
    await this.polling?.done;
    this.seen.clear();
    this.hub?.close();
    this.hub = undefined;
    this.discovery?.close();
    this.discovery = undefined;
    const server = this.listener;
    this.listener = undefined;
    await Promise.all([server?.close(), this.service?.inbox.close(), this.service?.outbox.close()]);
  }

  private async configure(input: Frame) {
    check(typeof input.enabled === "boolean" && validName(input.name) &&
      privateIP(input.host) && typeof input.discovery === "boolean");
    const next = { nodeId: this.cfg.nodeId, enabled: input.enabled, name: input.name.trim(),
      host: input.host, port: port(input.port), discovery: input.discovery && !input.host.startsWith("100.") };
    const prior = this.cfg;
    const restore = !!this.listener;
    this.changing = true;
    try {
      await this.disable();
      if (next.enabled) await this.enable(next);
      else { this.cfg = next; this.error = undefined; }
      this.storage.db.configure(this.cfg);
    } catch (e) {
      await this.disable();
      this.cfg = prior;
      if (restore) await this.enable(prior).catch(() => { this.error = "unavailable"; });
      throw e;
    } finally { this.changing = false; }
  }

  private invite(input: Frame) {
    const { hours = 0, limit = 0, workerId, workerIds } = input;
    const policy = input.policy === undefined ? undefined : readPolicy(input.policy);
    const ids = workerIds ?? (workerId === undefined ? [] : [workerId]);
    check(Array.isArray(ids) && !(workerIds !== undefined && workerId !== undefined));
    if (policy) {
      check(input.capability === undefined && input.reply === undefined && input.rules === undefined &&
        (policy.dispatch === "deny" || ids.length > 0));
      check(input.consultWorkers === undefined || typeof input.consultWorkers === "boolean");
      check(!input.consultWorkers || (policy.consult !== "deny" && ids.length > 0));
    }
    const capability = policy ? ids.length ? "worker" : "consult" : input.capability ?? "consult";
    check(capability === "consult" || capability === "draft" || capability === "worker");
    check(typeof hours === "number" && Number.isInteger(hours) && hours >= 0 && hours <= 8760);
    check(typeof limit === "number" && Number.isInteger(limit) && limit >= 0 && limit <= 10000);
    check(this.receiving, "unavailable");
    if (capability === "worker") check(ids.length && ids.length <= maxTargets && new Set(ids).size === ids.length);
    else check(!ids.length);
    const targets = ids.map(id => this.workers.target(id));
    const { host, port, nodeId } = this.cfg;
    const via = input.via ?? (this.hub ? "hub" : "direct");
    check(via === "hub" || via === "direct");
    const hubId = via === "hub" ? this.hub?.id : undefined;
    check(via === "direct" || hubId, "unavailable");
    const id = token();
    const grant: Grant = { ...(hubId && { hubId }), policy: policy ?? singleLane(capability, input.reply, input.rules),
      ...(policy && { relationId: id, shareKnowledge: true, ...(input.consultWorkers === true && { consultWorkers: true }) }),
      capability, id, secret: secret(), name: "", remaining: limit || unlimited,
      ...(targets.length && { targets, meshNested: true, workerName: targets.map(t => t.workerName).join(" · ") }),
      expiresAt: Date.now() + 600_000, duration: hours * 3600_000 };
    const data = { id: grant.id, secret: grant.secret, nodeId, ...(hubId ? { hubId } : { host, port }) };
    this.storage.db.save(grant);
    return { inviteId: grant.id, code: "pasa1." + Buffer.from(JSON.stringify(data)).toString("base64url") };
  }

  private async pair(input: Frame) {
    const code = invitation(input.code);
    const db = this.storage.db;
    check(code.nodeId !== this.cfg.nodeId && !db.link(code.id), "conflict");
    if (code.hubId === undefined) {
      const host = input.host ?? code.host;
      check(privateIP(host));
      code.host = host;
      code.port = port(input.port ?? code.port);
    } else check(code.hubId === this.hub?.id, "hubMismatch");
    const result = await this.request(code, { op: "pair", nodeId: code.nodeId,
      client: this.cfg.nodeId, name: this.cfg.name });
    check(result.nodeId === code.nodeId && validName(result.name) && validSecret(result.secret) &&
      typeof result.expiresAt === "number" && Number.isSafeInteger(result.expiresAt), "denied");
    const { capability, name, expiresAt, additional = [] } = result;
    const policy = result.policy === undefined ? undefined : publicPolicy(readPolicy(result.policy));
    check(capability === "consult" || capability === "draft" || capability === "worker", "denied");
    check(expiresAt >= 0 && Array.isArray(additional) && additional.length <= maxTargets &&
      (capability === "worker" || !additional.length), "denied");
    const keys = [{ ...result, id: code.id }, ...additional];
    const seen = new Set<string>();
    const links: Peer[] = keys.map(link => {
      check(link && validKey(link.id) && validSecret(link.secret) && !seen.has(link.id) && !db.link(link.id), "denied");
      const kind = link.capability ?? capability;
      check(kind === capability || (policy && kind === "consult"), "denied");
      if (kind === "worker") check(workerName(link.workerName), "denied");
      seen.add(link.id);
      return { ...code, capability: kind, ...(policy && { policy, relationId: code.id }), id: link.id, secret: link.secret, name, expiresAt,
        ...(kind === "worker" && link.workspaceWrite === true && { workspaceWrite: true as const }),
        ...(kind === "worker" && { workerName: link.workerName }), workerId: "pack." + link.id };
    });
    db.pair(links);
    for (const link of links) this.seen.set(link.id, Date.now());
  }

  private editPolicy(input: Frame) {
    const { db, inbox } = this.storage;
    const anchor = validKey(input.id) && db.grant(input.id);
    check(anchor && anchor.nodeId, "denied");
    const policy = readPolicy(input.policy);
    check(this.receiving, "unavailable");
    const grants = db.list("grant").filter(g => (g.relationId ?? g.id) === (anchor.relationId ?? anchor.id));
    for (const kind of ["consult", "dispatch"] as const) {
      check(policy[kind] === "deny" || grants.some(g => axis(g.capability) === kind), "unavailable");
    }
    const changes = grants.map(g => {
      const previous = policyOf(g);
      const affected = mode(g) !== policy[axis(g.capability)] || previous.reply !== policy.reply ||
        ((mode(g) === "pa" || previous.reply === "pa") && previous.rules !== policy.rules);
      return { ...g, policy, revision: (g.revision ?? 0) + Number(affected) };
    });
    db.pair(changes);
    for (const [index, change] of changes.entries()) {
      if (change.revision !== (grants[index]!.revision ?? 0)) inbox.revoke(change.id);
    }
  }

  pendingCount() { return this.service?.db.pendingCount ?? 0; }

  names() {
    const db = this.service?.db;
    if (!db) return {};
    return Object.fromEntries([...db.formerNames(), ...db.list("peer").map(p => [p.workerId,
      p.workerName ? p.name + " · " + p.workerName : p.name] as const)]);
  }

  private online(link: Grant | Peer) {
    const at = this.seen.get(link.id);
    return at === undefined ? undefined : Date.now() - at < 18_000;
  }

  // Only a trusted local host can resolve an event into actionable decisions.
  // Neither the event bus nor a remote peer receives approval IDs or drafts.
  approvals(): PendingApproval[] {
    const db = this.service?.db;
    if (!db || !this.listener || !db.pendingCount) return [];
    return db.tasks(true).flatMap(t => {
      if (t.direction !== "in" || t.status !== "pending" || !t.approvalId || !t.goal || !t.nodeId ||
          !t.approvalExpiresAt || t.approvalExpiresAt <= Date.now()) return [];
      const grant = db.grant(t.grantId);
      if (!grant || grant.nodeId !== t.nodeId || !validAt(grant.expiresAt) ||
          (grant.revision ?? 0) !== (t.revision ?? 0)) return [];
      return [{ key: t.key, approvalId: t.approvalId, expiresAt: t.approvalExpiresAt,
        nodeId: t.nodeId, name: t.name, revision: t.revision ?? 0, capability: t.capability, goal: t.goal,
        maxPermission: grant.capability === "worker" && grant.workspaceWrite ? "full" : "readOnly",
        ...(t.workerName && { worker: t.workerName }), ...(t.proposedReply && { proposedReply: t.proposedReply }) }];
    });
  }

  // Read-only projection for the owner's Web console. Never enqueue these as
  // channel messages or expose approval tokens and draft responses to Club.
  club() {
    const db = this.service?.db;
    const tasks = db?.tasks() ?? [];
    const meshPeers = (db?.list("peer") ?? []).map(peer => {
      const { workerId, nodeId, name, capability, workerName, workspaceWrite, expiresAt } = peer;
      const online = this.online(peer);
      const status = !this.listener ? "disabled" : online === undefined ? "unknown" : online ? "online" : "offline";
      return { workerId, nodeId, name, capability, workerName, workspaceWrite, expiresAt,
        policy: publicPolicy(policyOf(peer)), status, available: status === "online" && !!this.service?.outbox.available(peer) };
    });
    const meshInbox = tasks.filter(t => t.direction === "in" && t.receivedAt && t.nodeId).map(t => ({
      requestId: t.key, nodeId: t.nodeId, name: t.name, traceId: t.traceId, jobId: t.jobId, receivedAt: t.receivedAt,
      capability: t.capability, status: t.status, permission: t.permission, accessMode: t.accessMode, authorizedBy: t.authorizedBy,
      replyMode: t.replyMode, releaseDecision: t.releaseDecision, awaitingRelease: !!t.proposedReply, goal: t.goal,
    }));
    const meshOutgoing = tasks.filter(t => t.direction === "out").map(({ jobId, traceId, status, capability, name, workerName, updatedAt }) =>
      ({ jobId, traceId, status, capability, name, workerName, updatedAt }));
    return { meshPeers, meshInbox, meshOutgoing };
  }

  workerIds() {
    if (!this.listener || !this.service) return [];
    const { db, outbox } = this.service;
    return db.list("peer").filter(p => p.capability === "worker" && outbox.available(p)).map(p => p.workerId);
  }

  // The verified text already lives in the requester's job store. Neither side
  // chooses a filesystem path. The browser can download only the matching receipt.
  private artifact(task: Task) {
    if (task.direction !== "out" || task.capability !== "draft" || task.status !== "succeeded" || !task.jobId) return;
    const job = this.jobs.get(task.jobId);
    if (job?.status === "succeeded" && job.traceId === task.traceId && job.workerId === "pack." + task.grantId &&
        job.output && digest(job.output) === task.artifactDigest) return { name: "pasa-" + job.id + ".txt", text: job.output };
    return undefined;
  }

  snapshot() {
    const peers = this.service?.db.list("peer") ?? [];
    const grants = this.service?.db.list("grant") ?? [];
    const endpoint = this.service?.db.hub();
    const hub = this.hub?.snapshot() ?? (endpoint && { id: endpoint.id, host: endpoint.host,
      port: endpoint.port, status: "disabled", nodes: [] });
    const presence = (link: Grant | Peer) => {
      return { policy: policyOf(link), relationId: link.relationId ?? link.id, online: this.online(link) };
    };
    return { ...this.cfg, ...(hub && { hub }), configured: this.cfg.enabled, enabled: !!this.listener,
      workers: this.receiving ? this.workers.list() : [],
      canAccept: !!this.receiving, addresses: addresses(), error: this.error,
      grants: grants.map(link => {
        const { secret, duration, targets, binding, ...grant } = link;
        return { ...grant, ...presence(link), ...(this.workers.stale(link) && { stale: true }) };
      }),
      peers: peers.map(link => { const { secret, ...peer } = link; return { ...peer, ...presence(link) }; }),
      tasks: (this.service?.db.tasks() ?? []).map(({ artifactDigest, ...task }) => ({
        ...task, hasArtifact: !!artifactDigest && !!this.artifact({ ...task, artifactDigest }),
      })),
    };
  }

  private async apply(input: Frame): Promise<object> {
    const { db, inbox } = this.storage;
    if (input.op === "download") {
      check(validKey(input.key));
      const task = db.task(input.key);
      const artifact = task && this.artifact(task);
      check(artifact, "unavailable");
      return artifact;
    }
    let extra: object = {};
    if (input.op === "configure") await this.configure(input);
    else if (input.op === "leaveHub") {
      db.setHub();
      this.hub?.close();
      this.hub = undefined;
    } else if (input.op === "revoke") {
      check(validKey(input.id) && db.link(input.id));
      const revoked = db.grant(input.id);
      db.remove(input.id);
      if (revoked?.relationId) {
        const remaining = db.list("grant").filter(g => g.relationId === revoked.relationId);
        const kind = axis(revoked.capability);
        if (remaining.length && !remaining.some(g => axis(g.capability) === kind)) {
          db.pair(remaining.map(g => ({ ...g, policy: { ...policyOf(g), [kind]: "deny" } })));
        }
      }
      this.seen.delete(input.id);
      inbox.revoke(input.id);
    } else {
      check(this.listener, "unavailable");
      switch (input.op) {
        case "policy": this.editPolicy(input); break;
        case "decide":
          inbox.decide(input, grant => { if (grant.capability === "worker") this.workers.verify(grant); });
          break;
        case "hub": await this.joinHub(input.code); break;
        case "invite": extra = this.invite(input); break;
        case "join": await this.pair(input); break;
        case "scan": {
          const lan = await this.discovery?.scan() ?? [];
          const tails = await tailnet().catch(() => undefined);
          extra = { candidates: [
            ...lan.filter(c => privateIP(c.host)).map(c => ({ ...c, source: "lan" })),
            ...(tails?.peers ?? []).map(c => ({ ...c, source: "tailscale", port: 43938 })),
          ], tailnetIp: tails?.self, tailnetAvailable: !!tails };
          break;
        }
        default: throw new PackError("invalid");
      }
    }
    return { ...this.snapshot(), ...extra };
  }

  async act(input: unknown) {
    check(input && typeof input === "object" && !Array.isArray(input));
    check(!this.adminTask && !this.closing, "busy");
    try { return await (this.adminTask = this.apply(input as Frame)); }
    finally { this.adminTask = undefined; }
  }

  async close() {
    this.closing = true;
    await this.adminTask?.catch(() => {});
    await this.disable();
    this.service?.db.close();
  }
}

export const packPlugin = (options: Options) => definePlugin({
  manifest: { id: "pack", version: "0.1.0", apiVersion: "^1.0.0",
    requires: { services: { [jobExecutorKey]: "^1.0.0", [jobStoreKey]: "^1.0.0" } },
    provides: { [packKey]: "1.0.0", [packExecutorKey]: "1.0.0" } },
  async setup(ctx) {
    const node = new PackNode(options, ctx.get(jobStoreKey), ctx.get(jobExecutorKey), count => {
      void ctx.emit(meshPendingEvent, { count }).catch(() => console.warn("Mesh notification failed"));
    });
    ctx.onDispose(() => node.close());
    await node.start();
    ctx.provide(packKey, { names: () => node.names(), workerIds: () => node.workerIds(), pendingCount: () => node.pendingCount(), club: () => node.club(),
      approvals: () => node.approvals(), onPending: refresh => ctx.on(meshPendingEvent, refresh),
      snapshot: () => node.snapshot(), act: input => node.act(input) });
    ctx.provide(packExecutorKey, node.executor());
  },
});
