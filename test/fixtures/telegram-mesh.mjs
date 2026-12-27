// Loaded only by the isolated receiver process. No request leaves the fixture.
import { once } from "node:events";
import { EventEmitter } from "node:events";
const queue = [], bus = new EventEmitter();
process.on("message", item => { queue.push(item); bus.emit("next"); });
process.channel.unref();
globalThis.fetch = async (url, options) => {
  const ok = result => Response.json({ ok: true, result });
  if (!url.startsWith("https://api.telegram.org/bot123:fixture/")) throw new Error("No external traffic");
  if (url.endsWith("/getMe")) return ok({ id: 123, is_bot: true });
  if (url.endsWith("/getUpdates")) {
    if (!queue.length) await once(bus, "next", { signal: options.signal });
    return ok(queue.splice(0));
  }
  if (!url.endsWith("/sendMessage")) throw new Error("Unexpected request");
  process.send(JSON.parse(options.body));
  return ok({});
};
