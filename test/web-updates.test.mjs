import assert from "node:assert/strict";
import { test } from "node:test";
import { webConsoleKey, webPlugin } from "@pasa/channel-web";
import { Kernel } from "@pasa/kernel";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { profile } from "./fixtures.mjs";

async function consoleServer(t, updates) {
  const kernel = new Kernel([webPlugin, sqliteStorePlugin]);
  t.after(() => kernel.stop());
  await kernel.start(profile({ id: "store-sqlite", config: { path: ":memory:" } },
    { id: "channel-web", config: { port: 0 } }));
  const state = { version: "0.1.0", mode: "notify", enabled: true };
  const url = await kernel.get(webConsoleKey).start(() => ({ updates: state }), {
    ...(updates && { updates: (input) => updates(state, input) }),
  });
  return {
    read: async () => (await (await fetch(url + "/api/state")).json()).updates,
    send: (input, origin = url, query = "") => fetch(url + "/api/updates" + query, {
      method: "POST", headers: { "content-type": "application/json", ...(origin && { origin }) },
      body: JSON.stringify(input),
    }),
  };
}

test("console checks, selects an update mode and installs only the chosen version", async t => {
  const { send, read } = await consoleServer(t, async (state, input) => {
    if (input.action === "check") state.available = "0.2.0";
    if (input.action === "mode") state.mode = input.mode;
    if (input.action === "install") {
      if (input.version !== state.available) throw new TypeError("版本已变更，请重新检查。");
      state.installed = input.version;
      delete state.available;
    }
    return state;
  });
  assert.equal((await read()).mode, "notify");
  for (const mode of ["off", "auto", "notify"]) {
    const result = await send({ action: "mode", mode });
    assert.equal((await result.json()).mode, mode);
  }
  assert.equal((await (await send({ action: "check" })).json()).available, "0.2.0");
  const stale = await send({ action: "install", version: "0.1.1" });
  assert.equal(stale.status, 400);
  assert.match((await stale.json()).error, /重新检查/);
  const installed = await (await send({ action: "install", version: "0.2.0" })).json();
  assert.equal(installed.installed, "0.2.0");
  assert.equal(installed.version, "0.1.0");
  assert.deepEqual(await read(), installed);
});

test("update controls require the loopback origin, a known action and a stable version", async t => {
  let calls = 0;
  const { send } = await consoleServer(t, async () => { ++calls; throw new Error("private-path"); });
  const check = { action: "check" };
  for (const origin of ["", "https://example.invalid", "null"]) assert.equal((await send(check, origin)).status, 403);
  assert.equal((await send(check, undefined, "?source=elsewhere")).status, 403);
  for (const input of [null, [], "install", { action: "publish" }, { ...check, registry: "from-client" },
    { action: "mode", mode: "now" }, { action: "mode", mode: "off", args: [] },
    { action: "install", version: "1.0.0", name: "another-package" },
    ...[undefined, 3, "latest", "1", "01.0.0", "1.00.0", "1.0.0-beta.1", "1.0.0+build", "1.0.0 --flag",
      "1.0.0\n", "1.1.9007199254740992"].map(version => ({ action: "install", version }))]) {
    assert.equal((await send(input)).status, 400);
  }
  assert.equal(calls, 0);
  const failure = await send(check);
  assert.equal(calls, 1);
  assert.equal(failure.status, 400);
  assert.doesNotMatch(await failure.text(), /private-path/);
});

test("a Web host without update support does not expose the updater", async t => {
  const { send } = await consoleServer(t);
  assert.equal((await send({ action: "check" })).status, 404);
});
