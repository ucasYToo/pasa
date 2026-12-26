import { request, type IncomingMessage } from "node:http";
import { setTimeout as wait } from "node:timers/promises";

// Use a fresh loopback connection each time. node:http never follows redirects.
async function call(port: number, instanceId?: string) {
  const origin = new URL("http://127.0.0.1:" + port).origin;
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(origin + (instanceId ? "/api/stop" : "/api/service"), {
      method: instanceId ? "POST" : "GET", agent: false, signal: AbortSignal.timeout(2_000),
      headers: instanceId ? { origin, "content-type": "application/json" } : {},
    }, resolve);
    req.on("error", reject);
    req.end(instanceId ? JSON.stringify({ instanceId }) : undefined);
  });
  let body = "";
  for await (const chunk of res.setEncoding("utf8")) {
    body += chunk;
    if (body.length > 4096) throw new Error("Unexpected service response");
  }
  return { status: res.statusCode, data: JSON.parse(body) };
}

async function identify(port: number): Promise<{ instanceId: string; stopping: boolean } | undefined> {
  const result = await call(port).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ECONNREFUSED") return undefined;
    throw new Error(`Cannot verify Pasa on port ${port}. 无法确认端口 ${port} 上的 Pasa 服务。`);
  });
  if (!result) return;
  const { status, data } = result;
  if (status === 401 || status === 403) {
    throw new Error("Access restricted. Stop Pasa in the signed-in console or press Ctrl+C in the original terminal. 请登录控制台停止服务，或在启动终端按 Ctrl+C。");
  }
  if (status !== 200 || data?.service !== "pasa" || typeof data.instanceId !== "string"
      || !data.instanceId || typeof data.stopping !== "boolean") {
    throw new Error(`Check port ${port} and the Pasa version. 请检查端口 ${port} 和 Pasa 版本。`);
  }
  return data;
}

export async function stopService(args: string[]) {
  let port = 4173;
  if (args.length) {
    const [flag, value] = args;
    if (args.length !== 2 || flag !== "--port" || !value || !/^\d{1,5}$/.test(value) || +value < 1 || +value > 65535) {
      throw new TypeError("Use pasa stop [--port N] (1–65535). 请指定服务实际使用的端口。");
    }
    port = Number(value);
  }
  const current = await identify(port);
  if (!current) return `No service on port ${port}. 端口 ${port} 上没有运行中的服务。`;
  if (!current.stopping) {
    const { status, data } = await call(port, current.instanceId).catch(() => {
      throw new Error(`No stop receipt from port ${port}. 未收到端口 ${port} 的停止回执。`);
    });
    if (status === 409 && typeof data?.error === "string") {
      const reason = data.error.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 200);
      throw new Error(`Pasa declined the stop request on port ${port}. Check for an update or reload and retry. 停止请求被拒绝。${reason}`);
    }
    if (status !== 202 || data?.stopping !== true) {
      throw new Error(`Pasa declined the stop request on port ${port}. 请检查端口 ${port} 上的服务状态。`);
    }
  }
  // An accepted request may still be draining the service. Never stop a replacement.
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    await wait(100);
    const next = await identify(port);
    if (!next) return `Pasa stopped on port ${port}. 端口 ${port} 上的 Pasa 已停止。`;
    if (next.instanceId !== current.instanceId) break;
  }
  throw new Error(`Port ${port} is still in use. 端口 ${port} 仍在使用，无法确认服务已停止。`);
}
