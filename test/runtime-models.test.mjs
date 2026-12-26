import assert from "node:assert/strict";
import { test } from "node:test";
import { runtimeSelection } from "@pasa/types";
import { Preferences } from "../packages/cli/dist/settings.js";
import { profile } from "./fixtures.mjs";
import { launch, mockClaude } from "./web-host.mjs";

function preferences() {
  return new Preferences(profile("assistant", "core", "runtime-claude", "executor-local",
    { id: "store-sqlite", config: { path: ":memory:" } }), true);
}

test("one opaque selection contract keeps parent and child choices independent", () => {
  const parent = { model: "fictional", effort: "patient", instructions: "not a model option" };
  assert.deepEqual(runtimeSelection({}, parent), { model: "fictional", effort: "patient" });
  assert.deepEqual(runtimeSelection({ effort: "fast" }, parent), { model: "fictional", effort: "fast" });
  assert.deepEqual(runtimeSelection({ model: "new" }, parent), { model: "new" });
  assert.deepEqual(runtimeSelection(parent), { model: "fictional", effort: "patient" });
  for (const invalid of [{ model: null }, { model: [] }, { effort: false }, { effort: " high" }, { model: "a\nb" }]) {
    assert.throws(() => runtimeSelection(invalid), TypeError);
  }
});

test("new PA provider clears stale inherited overrides while preserving independent roles", () => {
  const prefs = preferences();
  const settings = prefs.read().settings;
  settings.pa = { runtime: "inherit", cwd: "", model: "sonnet", effort: "medium" };
  Object.assign(settings.shadow, { model: "opus", effort: "xhigh" });
  const w = settings.workers[0];
  w.model = "haiku";
  settings.workers.push({ ...w, id: "editor", runtime: "claude", effort: "low" });
  prefs.save(settings);
  prefs.activate();
  const config = id => prefs.build().plugins.find(p => p.id === id).config;
  assert.deepEqual(config("assistant").shadowSelection, { model: "opus", effort: "xhigh" });
  settings.pa = { runtime: "deepseek", cwd: "", model: "deepseek-flash", effort: "off" };
  const next = prefs.save(settings).settings;
  assert.equal(next.shadow.model, undefined);
  assert.equal(next.shadow.effort, undefined);
  assert.equal(next.workers[0].model, undefined);
  assert.deepEqual(next.workers[1], settings.workers[1]);
  assert.equal(settings.workers[0].model, "haiku");
  prefs.activate();
  const { paSelection, shadowSelection } = config("assistant");
  assert.deepEqual(paSelection, { model: "deepseek-flash", effort: "off" });
  assert.deepEqual(shadowSelection, paSelection);
  assert.deepEqual(config("executor-workers").inheritedSelection, paSelection);
  assert.throws(() => prefs.save({ ...next, shadow: { ...next.shadow, effort: "medium" } }), TypeError);
  assert.throws(() => prefs.save({ ...next, pa: { ...next.pa, model: "--bad" } }), TypeError);
  assert.equal(prefs.read().pending, false);
});

test("model endpoint uses only the registered plugin and does not send a turn or return handshake details", async t => {
  const cwd = await mockClaude(t, `
if (args.includes("--input-format")) {
  const control = JSON.parse(input);
  console.log(JSON.stringify({ type: "control_response", response: {
    subtype: "success", request_id: control.request_id, response: {
      account: "private-account-data", models: [
        {value:"sample", displayName:"Sample", supportedEffortLevels:["low", "max"]},
      ],
    },
  } }));
  process.exit(0);
}
const result = "欢迎。";`);
  const app = await launch(cwd, t.signal);
  try {
    const before = await app.state(s => s.messages.some(m => m.kind === "startup" && m.status === "sent"));
    const catalog = await app.api("models?runtime=claude&command=not-a-program");
    assert.deepEqual(catalog.models, [{ id: "sample", label: "Sample", efforts: ["low", "max"] }]);
    assert.doesNotMatch(JSON.stringify(catalog), /private-account-data|mock-claude/);
    for (const runtime of ["fake-echo", "__proto__", "invalid"]) {
      assert.deepEqual(await app.api("models?runtime=" + runtime), { models: [] });
    }
    const after = await app.api("state");
    assert.deepEqual(after.messages, before.messages);
    assert.deepEqual(after.jobs, []);
  } finally {
    await app.stop();
  }
});
