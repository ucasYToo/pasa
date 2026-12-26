import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultIm, feishuPlugin, imFromPlugin, imPluginConfig, larkPlugin, missingEnv, parseIm, telegramPlugin,
} from "@pasa/channels-im";

const telegram = { ...defaultIm, channel: "telegram", accountId: "123456", ownerId: "789012" };
const feishu = {
  ...defaultIm, channel: "feishu", accountId: "cli_app", ownerId: "ou_owner",
  tenantId: "tenant", conversationId: "oc_private",
};

test("disabled IM clears old address and credential references and yields no plugin", () => {
  assert.deepEqual(parseIm({ ...feishu, channel: "none", port: 9090, tokenEnv: "OLD_TOKEN" }), defaultIm);
  assert.equal(imPluginConfig(defaultIm), undefined);
  assert.deepEqual(missingEnv(defaultIm), []);
});

test("settings convert to regular plugin profiles without carrying hidden fields or requiring credentials", () => {
  const clean = parseIm({ ...feishu, ...telegram, tenantId: "old", port: 8001, appSecretEnv: "OLD_SECRET" });
  assert.deepEqual(clean, telegram);
  const entry = imPluginConfig(clean);
  assert.deepEqual(entry, { id: "channel-telegram", config: { accountId: "123456", ownerId: "789012" } });
  assert.deepEqual(imFromPlugin(entry.id, entry.config), telegram);
  const lark = {
    ...feishu, channel: "lark", port: 9876, appSecretEnv: "BOT_APP_SECRET",
    verificationTokenEnv: "BOT_VERIFICATION", encryptKeyEnv: "BOT_ENCRYPT_KEY",
  };
  for (const [settings, plugin] of [
    [{ ...telegram, tokenEnv: "TELEGRAM_TEST_TOKEN" }, telegramPlugin], [feishu, feishuPlugin], [lark, larkPlugin],
  ]) {
    const { id, config } = imPluginConfig(parseIm(settings));
    assert.equal(id, plugin.manifest.id);
    assert.equal(typeof plugin.prepare(config), "function");
    assert.deepEqual(imFromPlugin(id, config), settings);
    assert.ok(Object.values(config).every((value) => value !== "" && value !== 0));
  }
  assert.deepEqual(imFromPlugin("channel-feishu", {
    accountId: "cli_app", ownerId: "ou_owner", tenantId: "tenant", conversationId: "oc_private",
  }), feishu);
});

test("web settings reject raw credentials, unsupported plugins, malformed IDs and incomplete fields without echoing input", () => {
  const secret = "12345:DO_NOT_LOG_THIS";
  const hidden = (error) => error instanceof TypeError && !error.message.includes(secret);
  for (const extra of [{ token: secret }, { tokenEnv: secret }, { tokenEnv: "$BOT_TOKEN" }, { tokenEnv: "A=B" }]) {
    assert.throws(() => parseIm({ ...telegram, ...extra }), hidden);
    assert.throws(() => imFromPlugin("channel-telegram", { accountId: "23", ownerId: "45", ...extra }), hidden);
  }
  for (const key of ["verificationToken", "appSecret", "encryptKey", "verificationTokenEnv", "appSecretEnv", "encryptKeyEnv"]) {
    assert.throws(() => parseIm({ ...feishu, [key]: secret }), hidden);
  }
  const { port, ...incomplete } = defaultIm;
  for (const invalid of [
    null, [], {}, incomplete, { ...defaultIm, channel: "wechat" }, { ...telegram, ownerId: 12 },
    { ...telegram, accountId: "999999999999999999" }, { ...telegram, ownerId: "0" },
    { ...feishu, tenantId: "" }, { ...feishu, ownerId: "user" }, { ...feishu, conversationId: "chat" },
    ...[-1, 1.5, 65536, "1234", null, NaN].map((port) => ({ ...feishu, port })),
  ]) assert.throws(() => parseIm(invalid), TypeError);
  assert.throws(() => imFromPlugin("channel-web", {}), TypeError);
  assert.throws(() => imFromPlugin("channel-telegram", { accountId: "23", ownerId: "45", tenantId: "wrong" }), TypeError);
});

test("only missing variable names are reported, using the selected instance's defaults", (t) => {
  // An isolated environment also keeps these checks independent of real bot credentials.
  const original = process.env;
  process.env = {};
  t.after(() => { process.env = original; });
  assert.deepEqual(missingEnv(telegram), ["TELEGRAM_BOT_TOKEN"]);
  assert.deepEqual(missingEnv(feishu), ["FEISHU_APP_SECRET", "FEISHU_VERIFICATION_TOKEN", "FEISHU_ENCRYPT_KEY"]);
  assert.deepEqual(missingEnv({ ...feishu, channel: "lark" }), ["LARK_APP_SECRET", "LARK_VERIFICATION_TOKEN", "LARK_ENCRYPT_KEY"]);
  process.env.CUSTOM_TOKEN = "secret-value";
  process.env.FEISHU_APP_SECRET = "secret-value";
  process.env.FEISHU_VERIFICATION_TOKEN = "  ";
  assert.deepEqual(missingEnv({ ...telegram, tokenEnv: "CUSTOM_TOKEN" }), []);
  const settings = { ...feishu, encryptKeyEnv: "CUSTOM_KEY" };
  assert.deepEqual(missingEnv(settings), ["FEISHU_VERIFICATION_TOKEN", "CUSTOM_KEY"]);
  assert.doesNotMatch(JSON.stringify([parseIm(settings), imPluginConfig(settings), missingEnv(settings)]), /secret-value/);
});
