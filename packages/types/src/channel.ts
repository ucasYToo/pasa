import { createServiceKey } from "./plugin.js";

export interface ChannelInstance {
  readonly channelId: string;
  readonly accountId: string;
  readonly tenantId?: string;
}

export interface ChannelAddress extends ChannelInstance {
  readonly conversationId: string;
}

export interface ChannelIdentity extends ChannelInstance {
  readonly externalUserId: string;
}

export interface ChannelMessage {
  readonly id: string;
  readonly from: ChannelIdentity;
  /** Out-of-band directory choice from the local Club composer. Never parsed from message text. */
  readonly workerCwd?: string;
  readonly address: ChannelAddress;
  readonly text: string;
  readonly replyTo?: string;
}

export interface ChannelCapabilities {
  /** Inbound messages are authenticated, owner-only private messages for this account. */
  readonly privateOwner?: boolean;
  readonly acknowledgements: boolean;
  readonly replyTo: boolean;
  readonly suggestedReplies?: "draft" | "copy" | "text";
}

export interface SuggestedReply {
  readonly label: string;
  readonly text: string;
}

export interface ChannelReply {
  readonly role?: "pa" | "worker" | "shadow";
  readonly traceId?: string;
  readonly text: string;
  readonly replyTo?: string;
  readonly suggestedReplies?: readonly SuggestedReply[];
}

export interface ChannelAdapter {
  readonly instance: ChannelInstance;
  readonly capabilities: ChannelCapabilities;
  /** Buffered adapters can signal admission before a busy host consumes the message. */
  receive(signal: AbortSignal, onReady?: () => void, onAccepted?: (message: ChannelMessage) => void): AsyncIterable<ChannelMessage>;
  acknowledge?(message: ChannelMessage): Promise<void>;
  send(address: ChannelAddress, message: ChannelReply): Promise<void>;
}

export function channelAdapterKey(channelId: string) {
  return createServiceKey<ChannelAdapter>(`pasa.channel.${channelId}`);
}
