import { createHash } from "node:crypto";
import { imPluginConfig } from "@pasa/channels-im";
import { webConsoleKey, type WebMessage } from "@pasa/channel-web";
import { assistantKey } from "@pasa/core";
import { Kernel, type KernelConfig } from "@pasa/kernel";
import { channelAdapterKey, conversationStoreKey, definePlugin, jobStoreKey, type ChannelAdapter, type PasaPlugin } from "@pasa/types";
import { runChannel } from "./channel.js";
import type { Connection } from "./connections.js";

// Isolated links have their own PA, Shadow, tasks and memory. Do not join
// observation streams, global schedules or the main profile's management API.
export function scopedPlugins(profile: KernelConfig, link: Connection) {
  const { channel, accountId, tenantId, ownerId, conversationId } = link.im;
  const scope = createHash("sha256").update(JSON.stringify(
    [link.id, channel, accountId, tenantId, ownerId, conversationId],
  )).digest("hex").slice(0, 24);
  const plugins = profile.plugins.filter(({ id }) => id.startsWith("runtime-") ||
    ["assistant", "core", "executor-workers", "store-sqlite", "shadow-runtime", "shadow-insights"].includes(id))
    .map(entry => {
      if (entry.id !== "store-sqlite") return entry;
      const path = (entry.config as { path?: string } | undefined)?.path ?? ".pasa/pasa.sqlite";
      return { id: entry.id, config: { path: path === ":memory:" ? path : path + ".scope-" + scope } };
    });
  return plugins;
}

export class LinkedHosts {
  private children: Kernel[] = [];
  private listeners: Promise<void>[] = [];
  private statuses: Record<string, string> = Object.create(null);
  readonly mirrorStatuses = () => this.statuses;
  readonly extraChannels: { id: string; config: unknown; adapter: ChannelAdapter; linkId: string; label: string }[] = [];

  async start(parent: Kernel, profile: KernelConfig, catalog: readonly PasaPlugin[], links: Connection[], signal: AbortSignal) {
    const web = parent.has(webConsoleKey) ? parent.get(webConsoleKey) : undefined;
    // A child registry allows many instances of one adapter without aliases
    // in the Kernel. Only the adapter's cursor store is needed for shared links.
    const store = definePlugin({
      manifest: { id: "linked-store", version: "0.1.0", apiVersion: "^1.0.0",
        provides: { [conversationStoreKey]: "1.0.0" } },
      setup(ctx) { ctx.provide(conversationStoreKey, parent.get(conversationStoreKey)); },
    });
    for (const link of links) {
      const { id: linkId, label, im } = link;
      const entry = imPluginConfig(im)!;
      const transport = new Kernel([...catalog, store]);
      this.children.push(transport);
      await transport.start({ schemaVersion: 1, plugins: [{ id: "linked-store" }, entry] });
      const adapter = transport.get(channelAdapterKey(im.channel));
      if (!link.isolated) {
        this.extraChannels.push({ ...entry, linkId, label, adapter });
        continue;
      }
      const child = new Kernel(catalog);
      this.children.push(child);
      const { activePlugins } = await child.start({ schemaVersion: 1, plugins: scopedPlugins(profile, link) });
      const status = (value: string) => { this.statuses[linkId] = value; web?.refresh(); };
      const mirror = {
        linkId, label, status, adapter, incoming: parent.get(conversationStoreKey),
        record: (row: WebMessage) => web?.record({ ...row, isolated: true }),
      };
      this.listeners.push(runChannel(child, activePlugins, im.channel, entry.config, signal,
        undefined, undefined, undefined, false, { mirror }).catch(() => status("error")));
    }
  }

  busy() {
    return this.children.some(child => {
      if (!child.has(assistantKey)) return false;
      const pa = child.get(assistantKey);
      return [pa.status(), pa.shadowStatus()].some(s => s.startedAt || s.queued) ||
        child.get(jobStoreKey).list().some(j => ["queued", "running"].includes(j.status));
    });
  }

  async stop() {
    await Promise.allSettled(this.listeners);
    await Promise.all(this.children.map(child => child.stop()));
  }
}
