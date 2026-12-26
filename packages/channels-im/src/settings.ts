import { config } from "./common.js";
import { feishuPlugin, larkPlugin } from "./lark.js";
import { telegramPlugin } from "./telegram.js";
import { createWechatPlugin } from "./wechat.js";

const plugins = { telegram: telegramPlugin, feishu: feishuPlugin, lark: larkPlugin, wechat: createWechatPlugin() };

export interface ImSettings {
  channel: "none" | keyof typeof plugins;
  accountId: string;
  ownerId: string;
  tenantId: string;
  conversationId: string;
  port: number;
  tokenEnv: string;
  appSecretEnv: string;
  verificationTokenEnv: string;
  encryptKeyEnv: string;
}

export const defaultIm: ImSettings = Object.freeze({
  channel: "none", accountId: "", ownerId: "", tenantId: "", conversationId: "", port: 0,
  tokenEnv: "", appSecretEnv: "", verificationTokenEnv: "", encryptKeyEnv: "",
});

const keys = Object.keys(defaultIm);
const wechatFields = ["accountId", "ownerId"] as const;
const telegramFields = [...wechatFields, "tokenEnv"] as const;
const larkFields = [
  "accountId", "ownerId", "tenantId", "conversationId", "port", "appSecretEnv", "verificationTokenEnv", "encryptKeyEnv",
] as const;

const pluginFields = { wechat: wechatFields, telegram: telegramFields, feishu: larkFields, lark: larkFields };

export function imPluginConfig(settings: ImSettings): { id: string; config: Record<string, unknown> } | undefined {
  const { channel } = settings;
  if (channel === "none") return;
  if (!Object.hasOwn(plugins, channel)) throw new TypeError("暂不支持此 IM 渠道");
  const plugin = plugins[channel];
  const values: Record<string, unknown> = {};
  for (const key of pluginFields[channel]) {
    const value = settings[key];
    if (value === "" || value === 0) continue;
    if (key.endsWith("Env") && (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value))) {
      throw new TypeError("凭据栏只填写环境变量名，请勿输入密钥");
    }
    values[key] = value;
  }
  // The plugin's own schema checks the address and port. Setup alone reads credentials.
  plugin.prepare(values);
  return { id: plugin.manifest.id, config: values };
}

export function parseIm(input: unknown): ImSettings {
  const values = config(input, keys);
  for (const key of keys) {
    if (!Object.hasOwn(values, key) || typeof values[key] !== (key === "port" ? "number" : "string")) {
      throw new TypeError(`IM 配置字段缺失或类型错误 ${key}`);
    }
  }
  const { channel, port } = values;
  if (channel !== "none" && channel !== "telegram" && channel !== "feishu" && channel !== "lark" && channel !== "wechat") {
    throw new TypeError("暂不支持此 IM 渠道");
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError("回调端口应为 0 到 65535 的整数");
  }
  // Clear hidden fields on channel switches, including all identifiers when disabled.
  const active = imPluginConfig({ ...defaultIm, ...values, channel, port });
  return { ...defaultIm, channel, ...active?.config };
}

export function imFromPlugin(id: string, input: unknown): ImSettings {
  const channel = (Object.keys(plugins) as Array<keyof typeof plugins>).find((name) => plugins[name].manifest.id === id);
  if (!channel) throw new TypeError("暂不支持此 IM 插件");
  const values = config(input, [...pluginFields[channel]]);
  return parseIm({ ...defaultIm, ...values, channel });
}

export function missingEnv(settings: ImSettings): string[] {
  const im = parseIm(settings);
  if (im.channel === "none" || im.channel === "wechat") return [];
  const prefix = im.channel.toUpperCase();
  const names = im.channel === "telegram" ? [im.tokenEnv || "TELEGRAM_BOT_TOKEN"] : [
    im.appSecretEnv || `${prefix}_APP_SECRET`,
    im.verificationTokenEnv || `${prefix}_VERIFICATION_TOKEN`,
    im.encryptKeyEnv || `${prefix}_ENCRYPT_KEY`,
  ];
  return [...new Set(names)].filter((name) => !process.env[name]?.trim());
}
