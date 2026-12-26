import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { avatars } from "../packages/cli/dist/settings.js";
import { cats, roleAvatar, themes } from "../packages/channel-web/public/avatars.js";
import { avatarKey, portrait } from "../packages/channel-web/public/crew.js";

const asset = file => readFileSync(new URL("../packages/channel-web/public/" + file, import.meta.url));

// Only the language picker needs a browser. Keep module initialization and storage isolated per test.
function globals(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
}

let loads = 0;
function load() {
  return import("../packages/channel-web/public/i18n.js?test=" + ++loads);
}

test("first visit uses English, cancelled switches keep drafts, confirmed switches persist", async t => {
  const saved = new Map();
  let reloads = 0, allow = false;
  const toggle = { setAttribute(key, value) { this[key] = value; } };
  const composer = { value: "未发送的提问 <example>" };
  const heading = { data: "概览" };
  const doc = {
    documentElement: {},
    querySelector: key => key === "#language" ? toggle : composer,
    querySelectorAll: () => [],
    createTreeWalker() {
      const nodes = [heading];
      return { nextNode() { return this.currentNode = nodes.shift(); } };
    },
  };
  globals(t, {
    window: {}, document: doc, NodeFilter: { SHOW_TEXT: 4 },
    localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    location: { reload() { reloads++; } }, confirm: () => allow,
  });
  const en = await load();
  assert.equal(en.languageFor("unknown"), "en");
  let guardRemoved = 0;
  en.initializeLanguage(() => false, () => { guardRemoved++; });
  assert.equal(doc.documentElement.lang, "en-US");
  assert.equal(heading.data, "Overview");
  assert.equal(toggle.textContent, "中文");
  toggle.onclick();
  assert.equal(reloads, 0);
  assert.equal(guardRemoved, 0);
  assert.equal(saved.size, 0);
  assert.equal(composer.value, "未发送的提问 <example>");
  allow = true;
  toggle.onclick();
  assert.equal(reloads, 1);
  assert.equal(saved.get("pasa.language"), "zh");
  assert.equal(guardRemoved, 1);

  const zh = await load();
  heading.data = "概览";
  composer.value = "";
  let dirty = true;
  zh.initializeLanguage(() => dirty);
  assert.equal(doc.documentElement.lang, "zh-CN");
  assert.equal(heading.data, "概览");
  assert.equal(zh.errorText("设置无效"), "设置无效");
  assert.equal(toggle.textContent, "EN");
  allow = false;
  toggle.onclick();
  assert.equal(reloads, 1);
  dirty = false;
  toggle.onclick();
  assert.equal(reloads, 2);
  assert.equal(saved.get("pasa.language"), "en");
  assert.equal((await load()).language, "en");
});

test("unavailable browser storage falls back to English and avoids a reload loop", async t => {
  const toggle = { setAttribute() {} };
  let notice = "";
  const blocked = () => { throw new Error("blocked"); };
  globals(t, {
    window: {}, localStorage: { getItem: blocked, setItem: blocked }, alert: text => { notice = text; },
    NodeFilter: {}, document: { documentElement: {}, querySelector: () => toggle, querySelectorAll: () => [],
      createTreeWalker: () => ({ nextNode: () => false }) },
  });
  const en = await load();
  assert.equal(en.language, "en");
  en.initializeLanguage(() => false, () => assert.fail("blocked persistence must leave the draft guard active"));
  toggle.onclick();
  assert.match(notice, /local storage/i);
});

test("host errors translate once, retaining IDs, input, paths and model text verbatim", async t => {
  globals(t, { window: {}, localStorage: { getItem: () => "en" } });
  const { errorText } = await load();
  for (const [source, match] of [
    ["更新源请求失败（HTTP 429）。", /HTTP 429/],
    ["安装包校验失败，已停止更新。", /integrity/],
    ["读取调试记录失败。", /debug/],
    ["请检查 Codex 模型和推理强度", /Codex/],
    ["Shadow 工作指令必须为文本，最多 16000 个字符，不能包含 NUL", /Shadow.*16,000.*NUL/],
    ["工作目录不存在或无法访问，请重新选择目录。", /directory/],
    ["请根据微信提示输入数字验证码。", /WeChat/],
    ["只有 PA 定时任务可以指定接收人", /recipients/],
    ["请设置环境变量并重启服务 BOT_KEY、TEAM_TOKEN", /BOT_KEY, TEAM_TOKEN/],
    ["每个成员的记忆正文总计不能超过 12000 字符", /12000/],
    ["找不到任务 j17", /j17/],
  ]) {
    const text = errorText(source);
    assert.match(text, match);
    assert.doesNotMatch(text, /\p{Script=Han}/u);
    assert.equal(errorText(text), text);
  }
  const path = "/临时  目录/设置无效/<原样>.settings.json";
  const detail = errorText("本地设置无效，已回到模板。请检查 " + path);
  assert.ok(detail.endsWith(path));
  assert.equal(errorText(detail), detail);
  for (const text of [path, "请检查模型 ID 是什么意思？", "已收到。\n设置无效", "custom error", undefined]) {
    assert.equal(errorText(text), text);
  }
  const { messageParts } = await import("../packages/channel-web/public/club-debug.js");
  const input = "<system-reminder>\n设置无效\n</system-reminder>\n<user-message>设置无效</user-message>";
  const parts = messageParts({ actor: "pa", input });
  assert.equal(parts.message, "设置无效");
  assert.equal(parts.reminder, "设置无效");
});

test("each outfit has all three cats and every saved ID selects exactly one combination", () => {
  assert.deepEqual(cats.map(c => c.zh), ["跳跳", "卷卷", "躺躺"]);
  assert.deepEqual(cats.map(c => c.en), ["Skippy", "Rollie", "Snoozy"]);
  assert.equal(themes.length, 9);
  assert.equal(new Set(avatars).size, 27);
  assert.deepEqual(themes.slice(6).map(t => [t.zh, t.en]), [["忍者", "Ninja"], ["研究员", "Researcher"], ["学生", "Student"]]);
  for (const theme of themes) {
    assert.equal(theme.keys.length, cats.length);
    assert.ok(theme.zh && theme.en);
  }
  assert.deepEqual(themes.flatMap(t => t.keys).sort(), [...avatars].sort());
  const sprout = themes.find(theme => theme.en === "Sprout");
  assert.equal(roleAvatar(undefined, "pa"), sprout.keys[0]);
  assert.equal(roleAvatar({}, "shadow"), "shade");
  assert.equal(avatarKey({ id: "general" }), sprout.keys[2]);
  for (const avatar of avatars) {
    assert.equal(roleAvatar({ pa: { avatar } }, "pa"), avatar);
    assert.equal(roleAvatar({ shadow: { avatar } }, "shadow"), avatar);
  }
});

test("every accepted portrait maps to its own cell in the right local atlas", t => {
  globals(t, { document: { createElement() {
    const classList = new Set();
    return { classList, dataset: {}, setAttribute() {} };
  } } });
  const css = asset("crew.css").toString();
  const positions = [...css.matchAll(/\[data-avatar=(\w+)\]\s*\{\s*background-position:\s*([\d.]+)%?\s+([\d.]+)%?/g)];
  assert.deepEqual(positions.map(m => m[1]).sort(), [...avatars].sort());
  for (const [name, cols, rows, start] of [["crew", 3, 2, 0], ["crew-plus", 4, 3, 6], ["crew-extra", 3, 3, 18]]) {
    const png = asset(name + ".png");
    assert.equal(png.readUInt32BE(16) / cols, png.readUInt32BE(20) / rows);
    assert.ok(css.includes('url("/' + name + '.png")'));
    assert.ok(css.includes("background-size:" + cols * 100 + "% " + rows * 100 + "%"));
    for (let i = 0; i < cols * rows; ++i) {
      const avatar = avatars[start + i];
      const [, , x, y] = positions.find(m => m[1] === avatar);
      assert.ok(Math.abs(Number(x) - i % cols * 100 / (cols - 1)) < 0.001, avatar);
      assert.equal(Number(y), Math.floor(i / cols) * 100 / (rows - 1), avatar);
      const node = portrait({ avatar });
      assert.equal(node.dataset.avatar, avatar);
      assert.equal(node.classList.has("crew-plus"), name === "crew-plus", avatar);
      assert.equal(node.classList.has("crew-extra"), name === "crew-extra", avatar);
    }
  }
  assert.equal(avatarKey({ avatar: "__proto__", id: "writer" }), "fox");
});
