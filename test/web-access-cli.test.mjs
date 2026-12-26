import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { launchProfile } from "../packages/cli/dist/autostart.js";
import { readWebAccess } from "../packages/cli/dist/web-access.js";

const secret = "fictitious-passphrase";
const sample = (...args) => launchProfile(["--web", ...args]);
const envKey = "PASA_WEB_PASSWORD";
function cleanEnv(t) {
  const original = process.env[envKey];
  delete process.env[envKey];
  t.after(() => {
    if (original !== undefined) process.env[envKey] = original;
    else delete process.env[envKey];
  });
}

test("Web flags support any order, normalize HTTPS origins and never store a password value in the profile", () => {
  assert.deepEqual(launchProfile(["--origin", "https://Console.Example.com:443/", "cloud.json", "--host", "0.0.0.0",
    "--web", "--port", "9080", "--password-file", "sample password.txt"]), {
    web: true, host: "0.0.0.0", profile: resolve("cloud.json"), origin: "https://console.example.com",
    port: 9080, passwordFile: resolve("sample password.txt"),
  });
  assert.deepEqual(sample("--password", "cloud.json"), { web: true, profile: resolve("cloud.json"), password: true });
  assert.deepEqual(sample("--password", "--demo", "--host", "127.0.0.1"), {
    ...launchProfile(["--demo"]), password: true, host: "127.0.0.1",
  });
});

test("reject ambiguous, repeated, insecure and non-Web options without echoing their values", () => {
  const flags = [["--host", "0.0.0.0"], ["--password"], ["--password-file", "one"], ["--origin", "https://example.com"]];
  for (const flag of flags) {
    assert.throws(() => launchProfile(flag));
    assert.throws(() => launchProfile(["--demo", ...flag]));
    assert.throws(() => sample(...flag, ...flag));
    if (flag.length === 2) assert.throws(() => sample(flag[0]));
  }
  for (const args of [
    ["--web"], ["--demo", "--demo"], ["--demo", "test.json"], ["a.json", "b.json"], ["--unknown", secret],
    ["--password", secret], ["--password=" + secret], ["--password", "--password-file", "one"],
    ["--host", "localhost"], ["--host", "::"], ["--host", "192.0.2.1"], ["--password-file", "--demo"],
  ]) assert.throws(() => sample(...args), error => error instanceof TypeError && !error.message.includes(secret));
  for (const origin of ["http://example.org", "https:example.org", "https://example.org:0", "https://*.example.org",
    "https://example.org/path", "https://example.org?url", "https://example.org/#", "https://example.org\\foo",
    "https://user:" + secret + "@example.org", "https://example.org/.."]) {
    assert.throws(() => sample("--origin", origin), error => error.message.includes("--origin") && !error.message.includes(secret));
  }
});

test("default stays local, environment credentials are consumed once before children start, missing secrets fail closed", async t => {
  cleanEnv(t);
  assert.equal(await readWebAccess(sample()), undefined);
  assert.equal(await readWebAccess(sample("--host", "127.0.0.1")), undefined);
  for (const profile of [sample("--host", "0.0.0.0"), sample("--origin", "https://console.example.org")]) {
    await assert.rejects(readWebAccess(profile), /PASA_WEB_PASSWORD/);
  }
  process.env[envKey] = secret;
  const result = readWebAccess(sample());
  assert.equal(process.env[envKey], undefined);
  assert.deepEqual(await result, { host: "127.0.0.1", password: secret });
  process.env[envKey] = secret;
  assert.equal(await readWebAccess(launchProfile([])), undefined);
  assert.equal(process.env[envKey], undefined);
  process.env[envKey] = secret;
  const origin = "https://console.example.org:9443";
  assert.deepEqual(await readWebAccess(sample("--password", "--origin", origin, "--host", "0.0.0.0")),
    { host: "0.0.0.0", origin, password: secret });
  for (const invalid of ["", " ".repeat(20), "😺".repeat(11), "😺".repeat(257), secret + "\n", secret + "\r", secret + "\u2028"]) {
    process.env[envKey] = invalid;
    await assert.rejects(readWebAccess(sample()), error => error.message.includes("1024") && !error.message.includes(secret));
    assert.equal(process.env[envKey], undefined);
  }
});

test("password files contain one UTF-8 line, preserve spaces and fail explicitly when unavailable or ambiguous", async t => {
  cleanEnv(t);
  const dir = mkdtempSync(join(tmpdir(), "pasa-secret-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "password.txt");
  const profile = sample("--password-file", path);
  await assert.rejects(readWebAccess(profile), error => error.message.includes("--password-file") && !error.message.includes(path));
  await assert.rejects(readWebAccess(sample("--password-file", dir)), /--password-file/);
  for (const [password, newline] of [[secret, ""], [" " + secret + " ", "\n"], ["😺".repeat(256), "\r\n"]]) {
    writeFileSync(path, password + newline);
    assert.deepEqual(await readWebAccess(profile), { host: "127.0.0.1", password });
  }
  process.env[envKey] = secret;
  await assert.rejects(readWebAccess(profile), /PASA_WEB_PASSWORD/);
  assert.equal(process.env[envKey], undefined);
  for (const invalid of ["", "too-short", secret + "\n\n", secret + "\nmore", secret + "\0", "a".repeat(1027), Buffer.alloc(20, 0xff)]) {
    writeFileSync(path, invalid);
    await assert.rejects(readWebAccess(profile), error => !error.message.includes(secret) && !error.message.includes(path));
  }
});

test("password prompt requires a TTY, suppresses echo and restores terminal mode on completion or cancellation", () => {
  const module = new URL("../packages/cli/dist/web-access.js", import.meta.url).href;
  for (const mode of ["pipe", "submit", "cancel", "eof"]) {
    const script = `
      import { PassThrough } from "node:stream";
      import { readWebAccess } from ${JSON.stringify(module)};
      const tty = new PassThrough();
      tty.isTTY = ${mode !== "pipe"};
      tty.setRawMode = raw => { tty.isRaw = raw; };
      Object.defineProperty(process, "stdin", { value: tty });
      const pending = readWebAccess({web:true,password:true});
      const secret = process.env.SAMPLE;
      if (${mode === "eof"}) tty.end();
      else tty.write(secret + ${JSON.stringify(mode === "cancel" ? "\x03" : "\r")});
      try {
        const access = await pending;
        console.log(access.password === secret ? "accepted" : "wrong");
      } catch (e) { console.log(e.message); }
      if (tty.isRaw) process.exitCode = 1;
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", timeout: 3000, env: { SAMPLE: secret },
    });
    assert.equal(result.status, 0);
    assert.ok(!result.stderr.includes(secret) && !result.stdout.includes(secret));
    assert.match(result.stdout, mode === "pipe" ? /PASA_WEB_PASSWORD/ : mode === "submit" ? /accepted/ : /cancelled/);
  }
});
