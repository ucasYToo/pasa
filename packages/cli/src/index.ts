import { corePlugin, sessionServiceKey } from "@pasa/core";
import { Kernel, loadConfig } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";

async function main(): Promise<void> {
  const [path, ...words] = process.argv.slice(2);
  const config = await loadConfig(path ?? new URL("../../../examples/echo.json", import.meta.url));
  const kernel = new Kernel([corePlugin, echoRuntimePlugin, streamRuntimePlugin], { requiredPlugins: ["core"] });

  try {
    const report = await kernel.start(config);
    for (const skipped of report.skippedPlugins) console.warn(skipped.error);
    const events = await kernel.get(sessionServiceKey).runTurn(words.join(" ") || "Hello, Pasa.");
    console.log(events.flatMap((event) => event.type === "text" ? [event.text] : []).join(""));
  } finally {
    await kernel.stop();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
