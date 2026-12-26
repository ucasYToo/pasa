import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real Claude CLI gets only a temporary home and a loopback model endpoint.
export async function claudeEnvironment(t, home) {
  const server = createServer((req, res) => {
    req.resume();
    if (req.url.startsWith("/v1/messages/count_tokens")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ input_tokens: 2 }));
    }
    if (!req.url.startsWith("/v1/messages")) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: {
      id: "msg_local", type: "message", role: "assistant", model: "claude-sonnet-4-5", content: [],
      stop_reason: null, usage: { input_tokens: 2, output_tokens: 0 },
    } });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "PASA_LOCAL_OK" } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } });
    send("message_stop", {});
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return {
    PATH: process.env.PATH, TMPDIR: tmpdir(), SHELL: "/bin/sh", HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"),
    ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port, ANTHROPIC_API_KEY: "test-local-only",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1", HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost",
  };
}
