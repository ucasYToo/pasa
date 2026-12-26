import { missingEnv, parseIm, type ImSettings } from "@pasa/channels-im";

export interface Connection {
  id: string;
  label: string;
  im: ImSettings;
  isolated: boolean;
}

export function parseConnections(primary: ImSettings, input: unknown, notify: unknown) {
  if (!Array.isArray(input)) throw new TypeError("请检查消息连接列表");
  const ids = new Set(["primary", "web", "auto"]);
  const accounts = new Set<string>(), ports = new Set<number>();
  function register(im: ImSettings) {
    const account = JSON.stringify([im.channel, im.accountId, im.tenantId]);
    if (accounts.has(account)) throw new TypeError("这个机器人已添加。连接另一位成员请使用另一个机器人。");
    accounts.add(account);
    if (im.channel === "lark" || im.channel === "feishu") {
      const port = im.port || (im.channel === "lark" ? 8788 : 8787);
      if (ports.has(port)) throw new TypeError("每条推送连接需要不同的本机回调端口");
      ports.add(port);
    }
  }
  if (primary.channel !== "none") register(primary);
  const connections = input.map((item): Connection => {
    if (!item || typeof item.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(item.id)
        || ids.has(item.id) || typeof item.label !== "string" || /[\r\n\0]/.test(item.label)
        || item.label.length > 60 || typeof item.isolated !== "boolean"
        || Object.keys(item).some(key => !["id", "label", "im", "isolated"].includes(key))) {
      throw new TypeError("请检查消息连接名称、标识与上下文选项");
    }
    ids.add(item.id);
    const im = parseIm(item.im);
    if (im.channel === "none") throw new TypeError("请为这条连接选择聊天平台");
    register(im);
    return { id: item.id, label: item.label.trim(), im, isolated: item.isolated };
  });
  const notifyId = notify ?? "auto";
  if (typeof notifyId !== "string" || !(notifyId === "auto" || notifyId === "web" || notifyId === "primary" && primary.channel !== "none"
      || connections.some(c => c.id === notifyId && !c.isolated))) throw new TypeError("请选择有效的主动通知连接");
  return { im: primary, connections, notifyId };
}

export function missing(settings: { im: ImSettings; connections: Connection[] }) {
  return [...new Set([settings.im, ...settings.connections.map(c => c.im)].flatMap(missingEnv))];
}

type Links = { im: ImSettings; connections: Connection[]; notifyId: string };

export function destinations(settings: Links) {
  const targets = new Map<string, ImSettings>();
  if (settings.im.channel !== "none") targets.set("primary", settings.im);
  for (const link of settings.connections) if (!link.isolated) targets.set(link.id, link.im);
  return targets;
}

export function notificationTarget(settings: Links) {
  if (settings.notifyId !== "auto") return settings.notifyId;
  const ids = [...destinations(settings).keys()];
  return ids.length === 1 ? ids[0]! : "web";
}
