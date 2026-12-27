// Two independent terminals, either on loopback or on two trusted devices.
// Keep credentials off argv, out of exceptions, and out of normal Pasa profiles.
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { hubCode, startHub } from "@pasa/pack";

const packEntry = import.meta.resolve("@pasa/pack");
const { parseHubCode } = await import(new URL("hub-code.js", packEntry));
const { addresses, privateIP } = await import(new URL("wire.js", packEntry));

const root = fileURLToPath(new URL("../", import.meta.url));
const loopback = "127.0.0.1";
const [role, route, address = loopback, ...extra] = process.argv.slice(2);
const receiving = role === "receive";
const cancel = new AbortController();
const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(180_000)]);
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(name, () => cancel.abort());
const usage = "node scripts/mesh-smoke.mjs receive|send lan|hub [receiver-private-IPv4]";
let stage = usage;
function check(ok, problem) {
  if (ok) return;
  if (problem) stage = problem;
  throw new Error(stage);
}

// Compare the running JS as two unrelated local builds can share a package version.
function fingerprint() {
  const hash = createHash("sha256");
  const manifest = JSON.parse(readFileSync(join(root, "package.json")));
  const bases = manifest.pasaDistribution ? ["packages", "node_modules/@pasa"] : ["packages"];
  const files = ["scripts/mesh-smoke.mjs", "examples/pack.json"];
  for (const base of bases) for (const item of readdirSync(join(root, base), { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    const dir = base + "/" + item.name + "/dist/";
    for (const file of readdirSync(join(root, dir), { recursive: true })) {
      if (file.endsWith(".js")) files.push(dir + file.replaceAll("\\", "/"));
    }
  }
  for (const file of files.sort()) hash.update(file + "\0").update(readFileSync(join(root, file))).update("\0");
  return manifest.version + "-" + hash.digest("hex").slice(0, 20);
}

async function readTicket(build) {
  stage = "Check ticket and receiver IP / 请核对临时测试码和接收端地址";
  const input = createInterface({
    input: process.stdin, terminal: !!process.stdin.isTTY, historySize: 0,
    output: new Writable({ write(_data, _encoding, done) { done(); } }),
  });
  input.once("SIGINT", () => cancel.abort());
  const eof = () => cancel.abort();
  input.once("close", eof);
  process.stderr.write("Paste ticket, then Enter / 粘贴临时测试码并回车（隐藏输入）\n");
  let line;
  try {
    line = (await input.question("", { signal })).trim();
  } finally {
    input.off("close", eof);
    input.close();
  }
  check(/^smoke1\.[\w-]{1,4096}$/.test(line));
  const t = JSON.parse(Buffer.from(line.slice(7), "base64url"));
  check(t.build === build, "Build mismatch. Rebuild the same revision / 构建不一致，请用相同源码重新构建");
  check(t.route === route && /^pasa1\.[\w-]{1,1024}$/.test(t.code));
  const invite = JSON.parse(Buffer.from(t.code.slice(6), "base64url"));
  const endpoint = route === "hub" ? parseHubCode(t.hub) : invite;
  check(route === "hub" ? invite.hubId === endpoint.id : !t.hub && !invite.hubId);
  check(endpoint.host === address && Number.isInteger(endpoint.port) && endpoint.port >= 1024 &&
    endpoint.port <= 65535 && ![4173, 4174].includes(endpoint.port));
  return t;
}

async function until(read, matches) {
  while (true) {
    const value = await read();
    if (matches(value)) return value;
    await delay(200, undefined, { signal });
  }
}

async function openWeb(cwd, cleanup) {
  stage = "Start temporary Pasa / 启动临时实例";
  const child = spawn(process.execPath, [
    join(root, "packages/cli/dist/chat.js"), "--web", join(root, "examples/pack.json"), "--port", "0",
  ], {
    cwd, env: { HOME: cwd, TMPDIR: cwd, PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "ignore"],
  });
  const closed = new Promise(resolve => child.once("close", resolve));
  cleanup.push(async () => {
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
    await closed;
    clearTimeout(kill);
  });
  const lines = createInterface({ input: child.stdout, signal });
  const { value } = await lines[Symbol.asyncIterator]().next();
  lines.close();
  const origin = /^Pasa · (http:\/\/127\.0\.0\.1:\d+)$/.exec(value)?.[1];
  check(origin && !["4173", "4174"].includes(new URL(origin).port));
  const api = async (path, data) => {
    const response = await fetch(origin + "/api/" + path, {
      signal, redirect: "error",
      ...(data && { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(data) }),
    });
    check(response.ok);
    return response.json();
  };
  const mesh = body => api("mesh", body);
  stage = "Enable temporary Mesh / 开启临时 Mesh";
  const node = await mesh({
    op: "configure", name: receiving ? "Smoke Lab" : "Smoke Desk",
    host: receiving && route === "lan" ? address : loopback, port: 0, discovery: false, enabled: true,
  });
  check(node.enabled && node.canAccept && ![4173, 4174].includes(node.port));
  return { api, mesh };
}

async function receive({ api, mesh }, build, cleanup) {
  await api("memory", { scope: "worker:default", path: "notes/mesh.md", content: "Demo list: tea, water, lime" });
  let hub;
  if (route === "hub") {
    stage = "Start temporary Hub / 启动临时注册中心";
    const id = randomBytes(16).toString("hex"), secret = randomBytes(32).toString("base64url");
    const relay = await startHub({ host: address, port: 0, id, secret });
    cleanup.push(() => relay.close());
    check(![4173, 4174].includes(relay.port));
    hub = hubCode({ host: address, port: relay.port, id, secret });
    check((await mesh({ op: "hub", code: hub })).hub.status === "online");
  }
  stage = "Create invitation / 创建邀请";
  const { code } = await mesh({
    op: "invite", via: hub ? "hub" : "direct", policy: { consult: "allow", dispatch: "allow", reply: "allow" },
    workerIds: ["default"], hours: 1, limit: 1,
  });
  console.error("Private ticket · 3 min · share only with the test peer / 临时测试码仅私下交给另一端，限时 3 分钟");
  console.log("smoke1." + Buffer.from(JSON.stringify({ build, route, code, hub })).toString("base64url"));
  stage = "Wait for peer and both requests / 等待配对、咨询和委托";
  const snapshot = await until(mesh, s => {
    for (const task of s.tasks) check(["running", "succeeded"].includes(task.status), "Request failed / 请求失败");
    return s.tasks.length === 2 && s.tasks.every(t => t.status === "succeeded");
  });
  stage = "Check receiving PA and Worker / 核对接收方 PA 和 Worker";
  const traces = await api("traces");
  check(snapshot.grants.length === 2 && snapshot.grants.every(g => g.remaining === 0 && g.hubId === snapshot.hub?.id));
  for (const kind of ["consult", "worker"]) {
    const t = snapshot.tasks.find(x => x.direction === "in" && x.capability === kind);
    check(t?.releaseDecision === "allow" && traces.some(e => e.traceId === t.traceId &&
      e.actor === "pa" && e.operation === "runtime.turn" && e.phase === "completed"));
    if (kind === "consult") check(!t.jobId);
    else check(t.permission === "readOnly" && t.jobId && traces.some(e => e.traceId === t.traceId &&
      e.actor === "worker" && e.operation === "job.execute" && e.phase === "completed") &&
      traces.some(e => e.traceId === t.traceId && e.jobId === t.jobId && e.actor === "worker" &&
        e.operation === "tool" && e.toolName === "mesh.read" && e.phase === "completed"));
    console.log(kind, t.traceId);
  }
  // The outbox fetches completed answers on its next poll. Keep serving during that window.
  await delay(6000, undefined, { signal });
  for (const g of snapshot.grants) await mesh({ op: "revoke", id: g.id });
}

async function send({ api, mesh }, ticket) {
  stage = "Pair with test peer / 连接测试节点";
  if (ticket.hub) {
    check((await mesh({ op: "hub", code: ticket.hub })).hub.status === "online");
    await until(mesh, s => s.hub.nodes.some(n => n.name === "Smoke Lab"));
  }
  const paired = await mesh({ op: "join", code: ticket.code });
  for (const [kind, items] of [["consult", "tea, water"], ["worker", "tea, water, lime"]]) {
    stage = "Check PA delivery / 核对 PA 交付 · " + kind;
    const peer = paired.peers.find(p => p.capability === kind);
    check(peer && peer.hubId === paired.hub?.id && !peer.workspaceWrite);
    await api("messages", { id: randomUUID(), text: "/job --worker " + peer.workerId + " Count items: " + items });
    const job = await until(async () => (await api("state")).jobs.find(j => j.workerId === peer.workerId),
      j => j && (j.deliveredAt || ["failed", "cancelled", "interrupted"].includes(j.status)));
    const expected = "counted " + items.split(",").length + " items";
    check(job.status === "succeeded" && job.output?.includes(expected) && job.report?.text.includes(expected));
    const receipt = (await mesh()).tasks.find(t => t.direction === "out" && t.traceId === job.traceId);
    check(receipt?.status === "succeeded" && receipt.capability === kind);
    console.log(kind, job.traceId, expected);
  }
}

async function main() {
  check((receiving || role === "send") && ["lan", "hub"].includes(route) && !extra.length && privateIP(address));
  if (receiving) check(addresses().includes(address), "Choose a local private IPv4 / 请选择本机已有的内网 IPv4");
  stage = "Run npm run build first / 请先执行 npm run build";
  const build = fingerprint();
  console.error(role, route, address, build);
  const ticket = receiving ? undefined : await readTicket(build);
  const cwd = await mkdtemp(join(tmpdir(), "pasa-mesh-smoke-"));
  const cleanup = [() => rm(cwd, { force: true, recursive: true })];
  try {
    const app = await openWeb(cwd, cleanup);
    if (receiving) await receive(app, build, cleanup);
    else await send(app, ticket);
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
  console.log("PASS", role, route);
}

main().catch(() => {
  // Only known stage messages are safe to print. Parsing errors can contain ticket fragments.
  console.error(signal.aborted ? "Cancelled or timed out / 已取消或超时" : "FAIL", stage);
  process.exitCode = 1;
});
