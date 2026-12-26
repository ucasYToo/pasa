import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePack } from "../packages/channel-web/public/i18n.js";

const fr = JSON.parse(readFileSync(new URL("../examples/languages/fr.json", import.meta.url)));
const read = patch => parsePack(JSON.stringify({ ...fr, ...patch }));

test("packs require supported language tags, translations and the same numbered slots", () => {
  assert.equal(read({ locale: "fr-ca" }).locale, "fr-CA");
  for (const patch of [
    { version: "1" }, { name: " " }, { locale: "en" }, { locale: "ZH" }, { locale: "x--" },
    { messages: null }, { messages: [] }, { messages: { Title: " " } },
    { messages: { Title: {} } }, { messages: { "Task {0}": "Tâche" } },
    { messages: { "Task {0}": "Tâche {1}" } }, { messages: { "Task {0}": "{0} {0}" } },
  ]) assert.throws(() => read(patch));
});

test("a saved language pack is applied to UI keys only, with safe interpolation and English fallback", async t => {
  const pack = { ...fr, messages: { ...fr.messages,
    "Invalid settings.": "Réglages invalides.", "Missing": "", "{0} → {1}": "{1} ← {0}", "Lang": "fr",
  } };
  const state = new Map([["pasa.languagePacks", JSON.stringify([null, pack])], ["pasa.language", "fr"]]);
  for (const [key, value] of Object.entries({ window: {}, localStorage: { getItem: key => state.get(key) } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const module = "../packages/channel-web/public/i18n.js?";
  const { t: ui, errorText, locale } = await import(module + "fr");
  assert.equal(locale, "fr");
  assert.equal(ui("设置", "Settings"), "Réglages");
  assert.equal(ui("缺失", "Missing"), "Missing");
  assert.equal(ui("未知", "Untranslated"), "Untranslated");
  assert.equal(ui("", "{0} → {1}", "{1} $&", "Settings"), "Settings ← {1} $&");
  assert.equal(ui("", "{0}", "Settings"), "Settings");
  assert.equal(errorText("找不到任务 j17"), "Tâche j17 introuvable.");
  assert.equal(errorText("设置无效"), "Réglages invalides.");
  assert.equal(errorText("设置无效 /my/file"), "设置无效 /my/file");
  state.delete("pasa.languagePacks");
  assert.equal((await import(module + "removed")).locale, "en-US");
  state.set("pasa.languagePacks", "{");
  assert.equal((await import(module + "corrupt")).language, "en");
});
