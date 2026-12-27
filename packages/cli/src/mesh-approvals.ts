import { createHash, randomUUID } from "node:crypto";
import { meshSensitive, type ChannelReply, type ConversationStore } from "@pasa/types";
import type { PendingApproval } from "@pasa/pack";
import type { Admin } from "@pasa/channel-web";

interface Service {
  approvals(): PendingApproval[];
  onPending(refresh: () => void): () => void;
  act(input: unknown): Promise<object>;
}

export interface PrivateChat {
  owner: string;
  linkId: string;
  label: string;
  listening(): boolean;
  send(reply: ChannelReply): Promise<void>;
}

const selection = "mesh:approval-channel";
const receipts = "mesh:approval-notices";
const verified = (id: string) => "mesh:private:" + id;
const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const quote = (text: string) => JSON.stringify(text).replace(/[\u0085\u200b-\u200f\u2028-\u202e\u2066-\u2069]/gu,
  c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const stale = "该审批已处理、失效或编号不符。发送 /mesh 查看当前待办。 / No matching pending review. Send /mesh to refresh.";
const needsDetail = (text: string) => Array.from(text).length > 480;

function title(t: PendingApproval) {
  const kind = t.capability === "worker" ? "任务委托 / Task" : t.capability === "draft" ? "文稿 / Draft" : "咨询 / Consultation";
  return (t.proposedReply ? "审核回复 / Release reply" : "审批请求 / Accept request") + " · " + kind +
    "\n" + (meshSensitive(t.name) ? "Mesh" : quote(t.name)) + " · " + t.nodeId.slice(0, 8) +
    (t.worker && !meshSensitive(t.worker) ? " → " + quote(t.worker) : "") +
    (t.proposedReply ? "" : t.maxPermission === "full" ? " · 可写 / Can write" : " · 只读 / Read only");
}

function card(t: PendingApproval, code: string, detail: boolean): ChannelReply {
  const heading = "Pasa Mesh · " + title(t);
  const content = t.proposedReply || t.goal;
  const blocked = meshSensitive(t.goal) || meshSensitive(content);
  const long = !detail && needsDetail(content);
  const short = long ? Array.from(content).slice(0, 440).join("") + "…" : content;
  const body = blocked ? "内容仅限 Web 查看 / View in Web only" :
    (t.proposedReply ? (detail ? "外部请求 / Request " + quote(t.goal) + "\n" : "") +
      "拟发给对方 / Proposed reply " : "外部请求 / Request ") + quote(short);
  const suggestedReplies = [
    ...(!blocked && !long ? [{ label: t.proposedReply ? "允许发送 / Release" : "允许本次 / Accept", text: "/mesh allow " + code }] : []),
    { label: "拒绝 / Reject", text: "/mesh reject " + code },
    ...(!detail && !blocked ? [{ label: "详情 / Details", text: "/mesh show " + code }] : []),
  ];
  const deadline = new Date(t.expiresAt).toISOString().slice(0, 19).replace("T", " ") + " UTC";
  return { role: "pa", text: [heading, body, "截止 / Until " + deadline,
    "Web → Mesh · " + code].join("\n"), suggestedReplies };
}

// This host-side mailbox never routes drafts or commands through an LLM, a
// mirrored IM kernel, a default notification destination, or a saved PA route.
export class MeshApprovals {
  private readonly chats = new Map<string, PrivateChat>();
  private id: string;
  private epoch: string;
  private sending = false;
  private dirty = false;
  private closed = false;
  private readonly off: () => void;
  private readonly notices: Record<string, "attempted" | "failed" | "viewed">;

  constructor(private mesh: Service, private store: ConversationStore, chats: PrivateChat[]) {
    for (const chat of chats) this.chats.set(hash(chat.linkId, chat.owner), chat);
    this.id = store.get(selection) ?? "";
    this.epoch = store.get(selection + ":epoch") ?? "";
    this.notices = JSON.parse(store.get(receipts) ?? "{}");
    this.off = mesh.onPending(this.refresh);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.off();
  }

  console(service: NonNullable<Admin["pack"]>) {
    const snapshot = () => ({ ...service.snapshot(), approvalChannel: this.snapshot() });
    return { ...service, snapshot, act: async (input: unknown) => {
      if (input && typeof input === "object" && "op" in input && input.op === "approvalChannel") {
        this.select("id" in input ? input.id : undefined);
        return snapshot();
      }
      const result = await service.act(input);
      return "enabled" in result ? { ...result, approvalChannel: this.snapshot() } : result;
    } };
  }

  snapshot() {
    return {
      id: this.id, unavailable: !!this.id && !this.chats.has(this.id),
      failed: !!this.id && this.mesh.approvals().some(t => this.notices[this.code(t)] === "failed"),
      options: [...this.chats].map(([id, chat]) => ({
        id, label: chat.label, verified: !!this.store.get(verified(id)),
      })),
    };
  }

  select(id: unknown) {
    if (typeof id !== "string" || (id && !this.chats.has(id))) throw new TypeError("Unknown private chat");
    if (this.id === id) return;
    this.epoch = randomUUID();
    this.store.set(selection + ":epoch", this.epoch);
    this.store.set(selection, this.id = id);
    this.refresh();
  }

  // Called only after validating the adapter, account, tenant, private
  // conversation and sender. The first private message proves the route.
  accepted(owner: string) {
    for (const [id, chat] of this.chats) if (chat.owner === owner && !this.store.get(verified(id))) {
      this.store.set(verified(id), "1");
      this.refresh();
    }
  }

  private code(t: PendingApproval) {
    // A short selector, never a bearer credential. Recompute from the live
    // receipt. Changing phase, approved text, owner or revision invalidates it.
    return hash(this.id, this.epoch, t).slice(0, 12);
  }

  private mark(code: string, status: "failed" | "attempted" | "viewed") {
    this.notices[code] = status;
    this.store.set(receipts, JSON.stringify(this.notices));
  }

  refresh = () => {
    if (this.closed) return;
    this.dirty = true;
    if (!this.sending) void this.flush().catch(() => console.warn("Mesh approval notification unavailable"));
  };

  private async flush() {
    this.sending = true;
    try {
      while (this.dirty && !this.closed) {
        this.dirty = false;
        const chat = this.chats.get(this.id);
        if (!chat?.listening() || !this.store.get(verified(this.id))) return;
        // Re-read between sends so a Web decision or unbind takes effect.
        const current = new Map(this.mesh.approvals().map(t => [this.code(t), t]));
        const old = Object.keys(this.notices).filter(code => !current.has(code));
        for (const code of old) delete this.notices[code];
        if (old.length) this.store.set(receipts, JSON.stringify(this.notices));
        const next = [...current.keys()].find(code => !this.notices[code]);
        if (!next) return;
        // At most one proactive attempt, even if the transport loses its ACK.
        // The owner can always request /mesh or use the Web review queue.
        this.mark(next, "attempted");
        try { await chat.send(card(current.get(next)!, next, false)); }
        catch { if (!this.closed) this.mark(next, "failed"); }
        this.dirty = true;
      }
    } finally { this.sending = false; }
  }

  async command(owner: string, line: string): Promise<ChannelReply> {
    if (owner !== "local" && (this.chats.get(this.id)?.owner !== owner || !this.store.get(verified(this.id)))) {
      return { text: "此会话未绑定 Mesh 审批。 / This chat cannot review Mesh requests." };
    }
    const pending = this.mesh.approvals();
    if (line === "/mesh") {
      const text = pending.map(t => title(t) + "\n/mesh show " + this.code(t)).join("\n\n");
      return { text: text || "没有待审批的请求。 / No pending requests.",
        ...(owner === "local" && pending.length && { suggestedReplies: pending.slice(0, 5).map((t, i) => ({
          label: "查看详情 / Details " + (i + 1), text: "/mesh show " + this.code(t),
        })) }) };
    }
    const match = /^\/mesh (show|allow|reject) ([0-9a-f]{12})$/.exec(line);
    const items = match ? pending.filter(t => this.code(t) === match[2]) : [];
    const t = items[0];
    if (!match || !t || items.length !== 1) return { text: stale };
    const code = this.code(t);
    if (match[1] === "show") {
      this.mark(code, "viewed");
      return card(t, code, true);
    }
    const allow = match[1] === "allow";
    if (allow && (meshSensitive(t.goal) || meshSensitive(t.proposedReply ?? ""))) return { text: "请在 Web → Mesh 审核。 / Review in Web." };
    if (allow && needsDetail(t.proposedReply ?? t.goal) && this.notices[code] !== "viewed") {
      return { text: "请先核对全文 / Review the full text first\n/mesh show " + code };
    }
    try {
      await this.mesh.act({ op: "decide", key: t.key, approvalId: t.approvalId, decision: match[1] });
    } catch (error) {
      if (error && typeof error === "object" && "errorCode" in error && error.errorCode === "busy") {
        return { text: "当前繁忙，请稍后重试本次审批。 / Busy. Retry this decision shortly." };
      }
      return { text: stale };
    }
    return { text: title(t) + "\n" + (allow ? t.proposedReply ? "回复已放行。 / Reply released." :
      "已批准执行。 / Request accepted." : "已拒绝。 / Declined.") };
  }
}
