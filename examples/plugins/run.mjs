// @ts-check
import { corePlugin, sessionServiceKey } from "@pasa/core";
import { Kernel, loadConfig } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";
import { counterKey, counterPlugin, createReporter } from "./counter.mjs";

const kernel = new Kernel([
  corePlugin, echoRuntimePlugin, streamRuntimePlugin, counterPlugin, createReporter(console.log),
], { requiredPlugins: ["core", "example-counter"] });

const profile = await loadConfig(new URL("./profile.json", import.meta.url));
try {
  const { activePlugins, skippedPlugins } = await kernel.start(profile);
  for (const { error } of skippedPlugins) console.warn(error);
  console.log("Started:", activePlugins.join(" -> "));
  const sessions = kernel.get(sessionServiceKey);
  for (const text of ["First example", "Second example", "Third example"]) {
    await sessions.runTurn(text);
  }
  console.log("Completed turns:", kernel.get(counterKey).read());
} finally {
  await kernel.stop();
}
