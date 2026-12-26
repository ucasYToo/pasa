import assert from "node:assert/strict";
import { test } from "node:test";
import { modelOptions, paRuntime } from "../packages/channel-web/public/model-fields.js";

const catalog = {
  models: [
    { id: "long", efforts: ["quiet", "thorough"], defaultEffort: "quiet" },
    { id: "quick", efforts: [] },
  ],
  defaultModel: "quick",
  efforts: ["standard"],
  custom: true,
};

test("role selectors follow the configured PA runtime, including the launch template", () => {
  const template = { runtime: "test-plugin" };
  assert.equal(paRuntime({ runtime: "inherit" }, template), "test-plugin");
  assert.equal(paRuntime({ runtime: "other-plugin" }, template), "other-plugin");
  assert.deepEqual(modelOptions(catalog, {}, { model: "long", effort: "thorough" }), {
    model: "long", effort: "thorough", efforts: ["quiet", "thorough"],
  });
});

test("explicit models use their own efforts, including an empty set, without inheriting a PA effort", () => {
  const pa = { model: "long", effort: "thorough" };
  assert.equal(modelOptions(catalog, { model: "long" }, pa).effort, "quiet");
  assert.deepEqual(modelOptions(catalog, { model: "quick" }, pa).efforts, []);
  assert.deepEqual(modelOptions(catalog, { model: "custom-model" }, pa).efforts, ["standard"]);
  assert.deepEqual(modelOptions(catalog, {}).efforts, []);
  assert.deepEqual(modelOptions({ models: [] }, {}).efforts, []);
});
