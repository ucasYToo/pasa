import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";

test("Club shows and copies only the selected role's directory, including paths changed without a file revision", async t => {
  const directories = { pa: "/私有/<PA> & 记忆", shadow: "/shadow", "worker:one": "/worker" };
  let copied, data = { directories, scopes: Object.keys(directories), files: [] };
  t.mock.method(globalThis, "fetch", async () => Response.json(data));
  globalThis.window = { addEventListener() {} };
  globalThis.document = {};
  navigator.clipboard = { async writeText(path) { copied = path; } };
  t.after(() => { delete globalThis.window; delete globalThis.document; delete navigator.clipboard; });
  const { fileWorkspace } = await import("../packages/channel-web/public/memory.js");
  const { errorText } = await import("../packages/channel-web/public/i18n.js");
  assert.match(errorText("每个成员的常驻记忆正文总计不能超过 12000 字符"), /always-loaded.*12000/);
  const el = (tag, cls, ...parts) => ({
    cls, parts, classList: new Set(), contains: () => false, setAttribute() {},
    querySelector: () => ({ querySelector: () => null }),
    append(...items) { this.parts.push(...items); },
    replaceChildren(...items) { this.parts = items; },
    get text() { return this.parts.map(p => p?.text ?? p).join(" "); },
  });
  const div = (cls, ...parts) => el("div", cls, ...parts);
  const root = div("");
  const buttons = new Map();
  async function show(scope) {
    fileWorkspace(root, {
      route: "memory", scope, data: {}, div, el, hint: s => s, toast() {}, icon: s => s,
      button(cls, handler, ...parts) {
        buttons.set(parts.at(-1), handler);
        return el("button", cls, ...parts);
      },
    });
    await tick();
  }
  await show("pa");
  assert.match(root.text, /Agent folder.*私有\/<PA> & 记忆.*SOUL\.md.*memory\/core\.md.*memory\/notes\/.*memory\/raw\//);
  assert.match(root.text, /Local Markdown/);
  assert.doesNotMatch(root.text, /\/shadow|\/worker/);
  await buttons.get("Copy path")();
  assert.equal(copied, directories.pa);
  await show("shadow");
  assert.match(root.text, /daily\/HANDOFF\.md.*daily\/TODAY\.md.*\/shadow.*SOUL\.md/);
  await show("worker:one");
  assert.match(root.text, /\/worker.*CLAUDE\.md.*AGENTS\.md.*SOUL\.md.*memory\/core\.md/);
  assert.doesNotMatch(root.text, /\/shadow|HANDOFF\.md/);
  directories["worker:one"] = "/new-folder";
  await buttons.get("Refresh")();
  await buttons.get("Copy path")();
  assert.equal(copied, "/new-folder");
  delete data.directories;
  await buttons.get("Refresh")();
  assert.doesNotMatch(root.text, /Agent folder|Copy path|new-folder/);
});
