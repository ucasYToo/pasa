import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const asset = file => readFileSync(new URL("../packages/channel-web/public/" + file, import.meta.url), "utf8");

test("the password page only references public assets and uses a native password form", () => {
  const html = asset("login.html");
  const paths = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(new Set(paths), new Set(["/login.js", "/login.css", "/favicon.svg"]));
  assert.doesNotMatch(html, /<style|\s(?:style|on\w+)=|<script(?![^>]+src=)/i);
  assert.match(html, /<form [^>]*method="post"/);
  assert.match(html, /name="password" type="password" autocomplete="current-password" required/);
  assert.match(html, /<button type="submit"/);
  assert.doesNotMatch(asset("login.css"), /url\(|@import/i);
});

// Exercise the standalone script without opening a network listener.
function login(url, locale, fetch) {
  const elements = {};
  const get = key => elements[key] ??= {
    setAttribute(k, v) { this[k] = v; },
    focus() { this.focused = true; },
    select() { this.selected = true; },
  };
  const document = { documentElement: {}, querySelector: get };
  const location = new URL(url);
  let reloads = 0;
  location.reload = () => { reloads++; };
  const saved = new Map([["pasa.language", locale]]);
  const localStorage = { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) };
  const password = get("#password");
  password.type = "password";
  runInNewContext(asset("login.js"), { document, location, localStorage, fetch, AbortSignal });
  return {
    get, saved, password, reloads: () => reloads, location,
    send: () => get("form").onsubmit({ preventDefault() {} }),
  };
}

test("login warns on remote HTTP, switches language without losing input, and never stores a password", () => {
  for (const url of ["http://127.0.1.2", "http://localhost:4173", "http://[::1]", "https://pasa.test"]) {
    const page = login(url, "zh");
    assert.equal(page.get("#warning").hidden, true);
    assert.equal(page.get("label").textContent, "控制台密码");
  }
  const page = login("http://pasa.test:4173");
  assert.equal(page.get("#host").textContent, "pasa.test:4173");
  assert.match(page.get("#warning").textContent, /plain text/);
  page.password.value = "test value";
  page.get("#language").onclick();
  assert.match(page.get("#warning").textContent, /明文/);
  page.get("#reveal").onclick();
  assert.equal(page.password.type, "text");
  assert.equal(page.password.value, "test value");
  assert.deepEqual([...page.saved], [["pasa.language", "zh"]]);
});

test("password submission is single flight, sends JSON as typed and reloads the same route", async () => {
  const api = Promise.withResolvers(), calls = [];
  const page = login("https://pasa.test/#club/demo/j1", "en", (url, opts) => {
    calls.push({ url, opts });
    return api.promise;
  });
  page.password.value = "  test phrase  ";
  const loginRequest = page.send();
  assert.equal(page.password.disabled, true);
  assert.equal(page.get("button[type=submit]").disabled, true);
  await page.send();
  assert.equal(calls.length, 1);
  const [{ url, opts }] = calls;
  assert.equal(url, "/api/login");
  assert.equal(opts.method, "POST");
  assert.equal(opts.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(opts.body), { password: page.password.value });
  assert.equal(page.reloads(), 0);
  api.resolve(new Response(null, { status: 200 }));
  await loginRequest;
  assert.equal(page.reloads(), 1);
  assert.equal(page.location.hash, "#club/demo/j1");
});

test("failed sign-ins show the appropriate explanation and allow a retry", async () => {
  let status;
  const page = login("https://pasa.test", "en", async () => {
    if (!status) throw Error("offline");
    return new Response(null, { status, headers: { "Retry-After": "45" } });
  });
  for (const [code, expected] of [[401, /Incorrect password/], [403, /origin/], [429, /45 seconds/], [0, /connection/]]) {
    status = code;
    page.password.value = "example";
    await page.send();
    assert.match(page.get("#error").textContent, expected);
    assert.equal(page.password.disabled, false);
    assert.equal(page.get("button[type=submit]").disabled, false);
    assert.equal(page.reloads(), 0);
    page.password.oninput();
    assert.equal(page.get("#error").textContent, "");
  }
});
