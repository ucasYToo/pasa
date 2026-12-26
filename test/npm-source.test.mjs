import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { download, latest, trustedRegistry } from "../packages/cli/dist/npm-source.js";

const bytes = Buffer.from("Pasa test archive");
const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "pasa-registry-"));
  const file = join(dir, "update.tgz");
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/npm/pasa-cli/latest") return res.end(JSON.stringify(manifest));
    if (req.url === "/npm/archive.tgz") return res.end(bytes);
    if (req.url === "/redirect") return res.writeHead(302, { location: "/npm/archive.tgz" }).end();
    if (req.url === "/large") return res.writeHead(200, { "Content-Length": "999999999" }).flushHeaders();
    if (req.url === "/stream") return res.write("incomplete");
    if (req.url === "/chunked/pasa-cli/latest") {
      res.write(" ".repeat(1024 ** 2));
      return res.end("x");
    }
    res.writeHead(403).end("PRIVATE DETAILS");
  });
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const registry = origin + "/npm";
  const manifest = {
    name: "pasa-cli", pasaDistribution: 1, version: "0.11.0", engines: { node: ">=22.13" },
    dist: { integrity, tarball: registry + "/archive.tgz" },
    pasaReleaseNotes: "  优化进度\n\t显示。\x1b ",
  };
  return { registry, origin, requests, manifest, file };
}

test("npm source requires explicit HTTPS or loopback HTTP and rejects URL credentials", () => {
  assert.equal(trustedRegistry("https://REGISTRY.invalid/a///"), "https://registry.invalid/a/");
  assert.equal(trustedRegistry("http://[::1]:9000"), "http://[::1]:9000/");
  assert.equal(trustedRegistry("http://localhost"), "http://localhost/");
  for (const url of ["", undefined, "file:///tmp/a", "http://localhost.example", "http://192.168.0.1",
    "https://user:PRIVATE@registry.invalid", "https://registry.invalid/?token=PRIVATE", "https://registry.invalid#PRIVATE"]) {
    assert.throws(() => trustedRegistry(url), e => e instanceof TypeError && !e.message.includes("PRIVATE"));
  }
});

test("npm latest checks compatibility, serves one stable version and writes only verified bytes", async t => {
  const { registry, file, manifest, requests } = await fixture(t);
  const candidate = await latest(registry, "0.9.0");
  assert.deepEqual(candidate, { version: "0.11.0", ...manifest.dist, notes: "优化进度 显示。" });
  await download(registry, candidate, file);
  assert.deepEqual(requests, ["/npm/pasa-cli/latest", "/npm/archive.tgz"]);
  assert.deepEqual(await readFile(file), bytes);
  assert.equal(await latest(registry, "0.11.0"), undefined);
  assert.equal(await latest(registry, "1.0.0"), undefined);
  for (const version of ["2.0.0-beta.1", "2.0.0+build", "v2.0.0"]) {
    manifest.version = version;
    assert.equal(await latest(registry, "1.0.0"), undefined);
  }
});

test("npm metadata must identify the distribution, supported Node engine and same-origin archive", async t => {
  const { registry, manifest, origin } = await fixture(t);
  const original = { ...manifest };
  for (const override of [
    { name: "@pasa/cli" }, { name: "pasa" }, { pasaDistribution: 0 }, { version: "not-a-version" },
    { engines: { node: ">999" } }, { engines: null }, { dist: null },
    { dist: { ...original.dist, integrity: "sha1-deprecated" } },
    { dist: { ...original.dist, tarball: "https://registry.invalid/a" } },
  ]) {
    Object.assign(manifest, original, override);
    await assert.rejects(latest(registry, "0.1.0"), TypeError);
  }
  await assert.rejects(latest(origin + "/chunked", "0.1.0"), /过大/);
  await assert.rejects(latest(origin, "0.1.0"), e => e.message.includes("403") && !e.message.includes("PRIVATE"));
});

test("npm downloads reject changed origins, redirects, oversized or corrupted data and respect cancellation", async t => {
  const { registry, file, requests, origin } = await fixture(t);
  const candidate = await latest(registry, "0.1.0");
  const get = (change, signal) => download(registry, { ...candidate, ...change }, file, signal);
  await assert.rejects(get({ tarball: "https://registry.invalid/a" }), /同源/);
  await assert.rejects(get({ tarball: origin + "/redirect" }), TypeError);
  assert.deepEqual(requests, ["/npm/pasa-cli/latest", "/redirect"]);
  await assert.rejects(get({ tarball: origin + "/large" }), /过大/);
  await assert.rejects(get({ tarball: origin + "/stream" }, AbortSignal.timeout(100)), /取消/);
  await assert.rejects(get({ integrity: "sha512-" + Buffer.alloc(64).toString("base64") }), /校验失败/);
  await assert.rejects(readFile(file), { code: "ENOENT" });
});
