import assert from "node:assert/strict";
import { test } from "node:test";
import { renderConfig, renderSettingsNav, settingsHint } from "../packages/channel-web/public/admin.js";

function el(tag, cls, ...children) {
  return {
    tag, cls, children: children.flat().filter(Boolean),
    get firstChild() { return this.children[0]; },
    get text() { return this.children.map(c => c.text ?? c).join(" "); },
    append(...parts) { this.children.push(...parts); },
    replaceChildren(...parts) { this.children = parts; },
    setAttribute(k, v) { this[k] = v; },
    removeAttribute(k) { delete this[k]; },
    scrollIntoView() {},
    querySelector(selector) {
      return this.children.find(c => selector === "select" ? c.tag === selector
        : selector === "[aria-current]" ? c["aria-current"] : selector === 'a[href="' + c.href + '"]');
    },
  };
}
const ui = {
  el, div: (cls, ...children) => el("div", cls, ...children), hint: text => text, icon: () => null,
  link: (route, ...children) => Object.assign(el("a", "", ...children), { href: "#" + route }),
};

test("settings links and mobile selector share destinations and keep keyboard focus across hash navigation", t => {
  globalThis.location = {};
  t.after(() => { delete globalThis.location; });
  const sections = { network: "网络", channels: "消息渠道", settings: "工作区与运行时", service: "服务与账号",
    background: "后台任务", recall: "记忆整理", observation: "本地观察", extra: "附加设置" };
  const nav = el("aside");
  const render = route => renderSettingsNav(nav, { ...ui, symbols: {}, sections, route });
  render("service");
  const picker = nav.querySelector("select");
  const options = picker.children.flatMap(group => group.children);
  const links = nav.children.filter(c => c.tag === "a");
  assert.deepEqual(options.map(option => option.value), links.map(link => link.href.slice(1)));
  assert.equal(options.length, Object.keys(sections).length);
  assert.equal(picker.value, "service");
  assert.match(nav.querySelector("[aria-current]").text, /自启动、更新与停止/);
  assert.match(settingsHint("settings"), /调试/);
  assert.equal(settingsHint("extra"), "");
  picker.value = "observation";
  picker.onchange();
  assert.equal(location.hash, "observation");
  render(location.hash);
  assert.equal(nav.querySelector("select"), picker);
  assert.deepEqual(links.filter(link => link["aria-current"]).map(link => link.href), ["#observation"]);
  render("service");
  assert.equal(picker.value, "service");
});

test("background settings distinguish opening the list from creating a heartbeat and count active rules only", () => {
  const root = el("div");
  const routes = [];
  const ctx = { ...ui, route: "background", data: {}, link: (route, label) => { routes.push(route); return label; } };
  renderConfig(root, ctx);
  assert.doesNotMatch(root.text, /0 项已启用/);
  routes.length = 0;
  renderConfig(root, { ...ctx, current: { active: { schedules: [
    { enabled: true, notification: "quiet" }, { enabled: false, notification: "always" },
    { enabled: true }, { enabled: true }, { enabled: false },
  ] } } });
  assert.match(root.text, /PA 定时任务 1 项已启用 影子心跳 2 项已启用/);
  assert.deepEqual(routes, ["tasks/list", "tasks/schedule", "tasks/heartbeat", "roster"]);
});
