import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkWebhooks } from "../scripts/webhook-smoke.mjs";

test("Webhook HTTP, isolated profile, PA to read-only Worker, signed CI and replay across restarts", async () => {
  await checkWebhooks(process.execPath, [fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url))]);
});
