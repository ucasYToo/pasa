import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stopService } from "../packages/cli/dist/stop.js";

const entry = fileURLToPath(new URL("../packages/cli/dist/chat.js", import.meta.url));
const password = randomUUID();
async function launch(t, args = []) {
  const cwd = await mkdtemp(join(tmpdir(), "pasa-access-"));
  const env = { HOME: cwd, PATH: process.env.PATH, PASA_WEB_PASSWORD: password };
  const preload = [];
  if (args.includes("0.0.0.0")) {
    // Verify the requested bind without exposing even a test console to the network.
    await writeFile(join(cwd, "local.mjs"), `
      import { Server } from "node:http";
      const listen = Server.prototype.listen;
      Server.prototype.listen = function (port, host) {
        if (host !== "0.0.0.0" || port !== 0) throw new Error("Unexpected bind");
        return listen.call(this, port, "127.0.0.1");
      };
    `);
    preload.push("--import", "./local.mjs");
  }
  const child = spawn(process.execPath, [...preload, entry, "--web", "--demo", ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  t.after(async () => {
    child.kill("SIGTERM");
    await exited;
    await rm(cwd, { recursive: true, force: true });
    assert.ok(!output.includes(password));
  });
  const { value } = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
  const prefix = args.includes("--origin") ? args[args.indexOf("--origin") + 1] + "  ·  Upstream / 代理上游 " : "";
  assert.ok(value.startsWith("Pasa · " + prefix));
  assert.match(value.split(" ").at(-1), /^http:\/\/(?:127\.0\.0\.1|0\.0\.0\.0):\d+$/);
  const port = new URL(value.split(" ").at(-1)).port;
  const url = "http://127.0.0.1:" + port;
  function call(path, { host = "127.0.0.1:" + port, origin, cookie, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = request(url + path, {
        method: body ? "POST" : "GET", signal: AbortSignal.timeout(5000),
        headers: { host, ...(origin && { origin }), ...(cookie && { cookie }), ...(body && { "content-type": "application/json" }) },
      }, async res => {
        try {
          let text = "";
          for await (const chunk of res) text += chunk;
          resolve({ status: res.statusCode, text, cookie: res.headers["set-cookie"]?.[0], retry: res.headers["retry-after"] });
        } catch (error) { reject(error); }
      });
      req.once("error", reject);
      req.end(body && JSON.stringify(body));
    });
  }
  return { url, port, call };
}

test("one password gate protects all console data, writes, service control and live events", { timeout: 15000 }, async t => {
  const { url, port, call } = await launch(t);
  const page = await call("/");
  assert.match(page.text, /type="password"/);
  assert.doesNotMatch(page.text, /app\.js/);
  assert.equal((await call("/login.js")).status, 200);
  for (const path of ["/app.js", "/api/state", "/api/local", "/api/settings", "/api/memory", "/api/traces",
    "/api/directories", "/api/models", "/api/events", "/api/service"]) {
    assert.equal((await call(path)).status, 401, path);
  }
  for (const path of ["/api/messages", "/api/stop", "/api/settings", "/api/session", "/api/debug", "/api/updates", "/api/logout"]) {
    assert.equal((await call(path, { origin: url, body: {} })).status, 401, path);
  }
  await assert.rejects(stopService(["--port", port]), /signed-in console/);
  const login = options => call("/api/login", { origin: url, body: { password }, ...options });
  assert.equal((await login({ body: { password: "incorrect" } })).status, 401);
  assert.equal((await login({ origin: undefined })).status, 403);
  assert.equal((await login({ origin: "https://other.example" })).status, 403);
  const response = await login();
  assert.equal(response.status, 200);
  assert.match(response.cookie, /HttpOnly; SameSite=Strict; Max-Age=43200/);
  const cookie = response.cookie.split(";")[0];
  const state = await call("/api/state", { cookie });
  assert.deepEqual(JSON.parse(state.text).webAccess, { host: "127.0.0.1" });
  for (const path of ["/api/state", "/api/settings", "/api/traces"]) {
    const { text, status } = await call(path, { cookie });
    assert.equal(status, 200);
    assert.ok(!text.includes(password) && !text.includes(cookie.split("=")[1]));
  }
  const post = { body: { id: "one", text: "Hello" }, cookie };
  assert.equal((await call("/api/messages", post)).status, 403);
  assert.equal((await call("/api/messages", { ...post, origin: url })).status, 202);
  const events = await fetch(url + "/api/events", { headers: { cookie }, signal: AbortSignal.timeout(5000) });
  assert.equal(events.status, 200);
  const second = (await login()).cookie.split(";")[0];
  const logout = await call("/api/logout", { cookie, origin: url, body: {} });
  assert.match(logout.cookie, /Max-Age=0/);
  assert.match(await events.text(), /event: signed-out/);
  assert.equal((await call("/api/state", { cookie })).status, 401);
  assert.equal((await call("/api/state", { cookie: second })).status, 200);
});

test("a configured HTTPS proxy fixes the public Host, origin and Secure cookie", async t => {
  const origin = "https://console.example.test";
  const { call, url } = await launch(t, ["--origin", origin]);
  const host = new URL(origin).host;
  const body = { password };
  assert.equal((await call("/")).status, 403);
  assert.equal((await call("/api/login", { host, origin: url, body })).status, 403);
  const result = await call("/api/login", { host, origin, body });
  assert.equal(result.status, 200);
  assert.match(result.cookie, /^__Host-pasa_session_.*; Secure$/);
  const cookie = result.cookie.split(";")[0];
  assert.equal((await call("/api/state", { host, cookie })).status, 200);
  assert.equal((await call("/api/state", { host: "another.test", cookie })).status, 403);
});

test("all-interface option accepts remote Host with matching origin, scopes cookies and limits login retries", async t => {
  const { port, call } = await launch(t, ["--host", "0.0.0.0"]);
  const host = "console.example.test:" + port;
  const origin = "http://" + host;
  const result = await call("/api/login", { host, origin, body: { password } });
  assert.equal(result.status, 200);
  const cookie = result.cookie.split(";")[0];
  assert.equal((await call("/api/state", { cookie })).status, 401);
  assert.equal((await call("/api/state", { host, cookie, origin: "https://elsewhere.test" })).status, 403);
  for (let i = 0; i < 8; ++i) {
    assert.equal((await call("/api/login", { host, origin, body: { password: "wrong" } })).status, 401);
  }
  const throttled = await call("/api/login", { host, origin, body: { password } });
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.retry) > 0);
  assert.equal(JSON.parse((await call("/api/state", { host, cookie })).text).webAccess.host, "0.0.0.0");
});
