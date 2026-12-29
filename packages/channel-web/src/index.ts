import qrcode from "qrcode-generator";
import { randomUUID } from "node:crypto";
import { EventEmitter, on, once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type ConsoleAccess, requestOrigin } from "./access.js";
export { ConsoleAccess } from "./access.js";
import {
  channelAdapterKey, createServiceKey, definePlugin, meshPendingEvent, traceEvent, traceStoreKey,
  type ChannelMessage, type ChannelReply, type DebugStore,
} from "@pasa/types";
export { avatars, cats, roleAvatar, themes } from "../public/avatars.js";

export interface WebMessage extends Omit<ChannelReply, "role"> {
  id: string;
  at: number;
  role: "user" | "pa" | "worker" | "shadow";
  channel: "web" | "telegram" | "feishu" | "lark" | "wechat";
  linkId?: string;
  isolated?: boolean;
  peer: string;
  status: "received" | "sent" | "failed" | "pending";
  durationMs?: number;
  jobIds?: readonly string[];
  kind?: "startup" | "dispatch" | "retry" | "report" | "schedule" | "reminder" | "system" | "webhook";
  quiet?: boolean;
}

interface Controls {
  debug?: Pick<DebugStore, "enabled" | "persistent" | "setEnabled" | "read"> & {
    observation?(traceId: string, spanId: string): object | undefined;
  };
  session(action: "interrupt" | "new"): void;
  memory: { list(): object; save(input: unknown): object; review?(): object };
  /** A host may keep this bounded UI projection across an in-process reload. */
  history?: Map<string, WebMessage>;
}

export interface Admin {
  webhooks?: {
    snapshot(): object;
    manage(input: unknown): object;
    handle(id: string, req: IncomingMessage, res: ServerResponse): Promise<void>;
  };
  pack?: { names(): Record<string, string>; workerIds?(): string[]; pendingCount?(): number; club?(): object; snapshot(): object; act(input: unknown): Promise<object> };
  access?: ConsoleAccess;
  observation?: {
    read(runtime: string, sessionId: string): object[];
    configure(input: unknown): Promise<void>;
  };
  directories?(path: string): Promise<object>;
  createDirectory?(parent: string, name: string): Promise<{ path: string }>;
  workerDirectory?(text: string, selected: string): string;
  models?(runtime: string): Promise<object>;
  read(): object;
  save(input: unknown): object;
  schedule?(input: unknown): object;
  updates?(input: unknown): Promise<object>;
  autostart?: {
    snapshot(): { supported: boolean; enabled: boolean };
    set(enabled: boolean): { supported: boolean; enabled: boolean };
  };
  wechat?(input: unknown, signal: AbortSignal): Promise<{
    id: string; status: string; qr?: string; accountId?: string; ownerId?: string;
  }>;
  apply(): void;
  stop?(): void;
}

function updateAction(input: unknown) {
  if (!input || typeof input !== "object" || !("action" in input)) return false;
  const count = Object.keys(input).length;
  if (input.action === "check") return count === 1;
  if (count !== 2) return false;
  if (input.action === "mode" && "mode" in input) {
    return input.mode === "off" || input.mode === "notify" || input.mode === "auto";
  }
  return input.action === "install" && "version" in input && typeof input.version === "string"
    && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(input.version)
    && input.version.split(".").every(n => Number.isSafeInteger(Number(n)));
}

export const webConsoleKey = createServiceKey<{
  start(snapshot: () => object, admin?: Admin, controls?: Controls): Promise<string>;
  record(message: WebMessage): void;
  refresh(): void;
}>("pasa.web.console");

const instance = { channelId: "web", accountId: "local" };
const address = { ...instance, conversationId: "local" };
const key = channelAdapterKey("web");
const assets = new Map<string, readonly [string, string]>([
  ["/", ["index.html", "text/html"] as const],
  ["/login.html", ["login.html", "text/html"]],
  ["/login.js", ["login.js", "text/javascript"]],
  ["/login.css", ["login.css", "text/css"]],
  ["/browser-id.js", ["browser-id.js", "text/javascript"]],
  ["/favicon.ico", ["favicon.ico", "image/x-icon"] as const],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"] as const],
  ["/crew-plus.png", ["crew-plus.png", "image/png"] as const],
  ["/crew-extra.png", ["crew-extra.png", "image/png"] as const],
  ["/crew.png", ["crew.png", "image/png"] as const],
  ["/observatory.png", ["observatory.png", "image/png"] as const],
  ["/observatory-mobile.png", ["observatory-mobile.png", "image/png"] as const],
  ["/avatars.js", ["avatars.js", "text/javascript"] as const],
  ["/club-model.js", ["club-model.js", "text/javascript"] as const],
  ["/club-local.js", ["club-local.js", "text/javascript"] as const],
  ["/club-debug.js", ["club-debug.js", "text/javascript"] as const],
  ["/model-fields.js", ["model-fields.js", "text/javascript"] as const],
  ["/i18n.js", ["i18n.js", "text/javascript"] as const],
  ["/directory-picker.js", ["directory-picker.js", "text/javascript"] as const],
  ["/mesh-graph.js", ["mesh-graph.js", "text/javascript"] as const],
  ["/app.js", ["app.js", "text/javascript"] as const],
  ["/style.css", ["style.css", "text/css"] as const],
]);
for (const name of ["admin", "memory", "pack", "panels", "prompts", "schedules", "webhooks", "studio", "crew", "club", "club-trace", "club-views", "shadow-chat", "channels"]) {
  assets.set(`/${name}.js`, [`${name}.js`, "text/javascript"]);
  assets.set(`/${name}.css`, [`${name}.css`, "text/css"]);
}

export const webPlugin = definePlugin({
  manifest: {
    id: "channel-web", version: "0.1.0", apiVersion: "^1.0.0",
    requires: { services: { [traceStoreKey]: "^1.0.0" } },
    provides: { [key]: "1.0.0", [webConsoleKey]: "1.0.0" },
  },
  schema: {
    parse(input: unknown = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).some((k) => k !== "port")) throw new TypeError("Invalid Web config");
      const port = "port" in input ? input.port : 4173;
      if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
        throw new TypeError("Expected a local Web port");
      }
      return port;
    },
  },
  setup(ctx, port) {
    const traces = ctx.get(traceStoreKey);
    let messages = new Map<string, WebMessage>();
    // The bounded conversation can evict a row before its turn reaches the serial listener.
    const waiting = new Map<string, number>();
    const streams = new Set<ServerResponse>();
    const service = { service: "pasa", instanceId: randomUUID(), stopping: false };
    const stoppingEvent = "event: stopping\ndata: " + service.instanceId + "\n\n";
    const incoming = new EventEmitter();
    let snapshot: () => object;
    let boundPort = 0;
    let admin: Admin | undefined;
    let controls: Controls | undefined;
    const refresh = () => {
      for (const stream of streams) stream.write("data: update\n\n");
    };
    ctx.on(traceEvent, refresh);
    ctx.on(meshPendingEvent, refresh);
    function record(message: WebMessage) {
      if (message.channel === "web" && message.role === "user" && message.status === "received") {
        const at = waiting.get(message.id);
        if (at !== undefined) {
          message = { ...message, at };
          waiting.delete(message.id);
        }
      }
      messages.set(message.id, message);
      if (messages.size > 300) messages.delete(messages.keys().next().value!);
      refresh();
    }

    // Serve one coherent UI for the lifetime of this process. An npm upgrade
    // can switch the on-disk package while this server still owns active chats.
    const contents = new Map<string, Buffer>();
    const server = createServer(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const access = admin?.access;
      // Only this exact POST endpoint authenticates the provider independently.
      // Never normalize an untrusted path into an exception for console routes.
      const hook = req.method === "POST" && /^\/webhooks\/([a-f0-9]{32})$/.exec(req.url ?? "");
      const origin = requestOrigin(req, boundPort, access, !!hook);
      if (!origin || !req.url?.startsWith("/") || req.url.startsWith("//")) {
        res.writeHead(403, { "Content-Type": "application/json" }).end("{}");
        return;
      }
      try {
        const url = new URL(req.url, origin);
        if (url.origin !== origin) { res.writeHead(403).end(); return; }
        const path = url.pathname;
        if (hook) {
          if (!admin?.webhooks || service.stopping) { res.writeHead(404).end(); return; }
          return await admin.webhooks.handle(hook[1]!, req, res);
        }
        const session = access?.session(req, origin, boundPort);
        if (access && req.method === "POST" && (path === "/api/login" || path === "/api/logout")) {
          res.setHeader("Content-Type", "application/json");
          if (url.search || req.headers["content-type"]?.split(";")[0] !== "application/json") throw new TypeError();
          if (path === "/api/login") return await access.login(req, res, origin, boundPort);
          if (session) return access.logout(res, boundPort, session.id);
        }
        const locked = access && !session;
        if (locked && !(req.method === "GET" && ["/", "/login.js", "/login.css", "/favicon.ico", "/favicon.svg"].includes(path))) {
          res.writeHead(401, { "Content-Type": "application/json" }).end("{}");
          return;
        }
        const file = locked && path === "/" ? "/login.html" : path;
        const asset = assets.get(file);
        if (req.method === "GET" && asset) {
          const body = contents.get(file)!;
          const type = asset[1];
          res.writeHead(200, { "Content-Type": type.startsWith("text/") ? type + "; charset=utf-8" : type }).end(body);
          return;
        }
        if (req.method === "GET" && path === "/api/events") {
          res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
          streams.add(res);
          session?.streams.add(res);
          res.write(service.stopping ? stoppingEvent : "data: connected\n\n");
          res.on("close", () => { streams.delete(res); session?.streams.delete(res); });
          return;
        }
        res.setHeader("Content-Type", "application/json");
        if (req.method === "GET" && (path === "/api/mesh" || path === "/api/pack") && admin?.pack) {
          res.end(JSON.stringify(admin.pack.snapshot()));
          return;
        }
        if (req.method === "GET" && path === "/api/service" && admin?.stop) {
          res.end(JSON.stringify(service));
          return;
        }
        if (req.method === "GET" && path === "/api/local" && admin?.observation) {
          const runtime = url.searchParams.get("runtime"), sessionId = url.searchParams.get("sessionId");
          if (!runtime || !sessionId) throw new TypeError();
          res.end(JSON.stringify(admin.observation.read(runtime, sessionId)));
          return;
        }
        if (req.method === "GET" && path === "/api/state") {
          const state = snapshot();
          const session = "session" in state ? state.session : null;
          const queue = session && typeof session === "object" && "queued" in session && typeof session.queued === "number"
            ? { session: { ...session, queued: session.queued + waiting.size } } : {};
          const debug = controls?.debug;
          res.end(JSON.stringify({ ...state, ...queue, messages: [...messages.values()],
            ...(access && { webAccess: { host: access.host, origin: access.origin } }),
            ...(admin?.pack && { packNames: admin.pack.names(), packWorkers: admin.pack.workerIds?.(), meshPending: admin.pack.pendingCount?.(),
              ...admin.pack.club?.() }),
            ...(admin?.stop && { service }),
            ...(debug && { debug: { enabled: debug.enabled, persistent: debug.persistent } }),
            ...(admin?.autostart && { autostart: admin.autostart.snapshot() }),
          }));
          return;
        }
        if (req.method === "GET" && path === "/api/traces") {
          const after = Number(url.searchParams.get("after"));
          if (!Number.isSafeInteger(after) || after < 0) throw new TypeError();
          res.end(JSON.stringify(traces.list({ after })));
          return;
        }
        if (req.method === "GET" && path === "/api/directories" && admin?.directories) {
          try {
            res.end(JSON.stringify(await admin.directories(url.searchParams.get("path") ?? "")));
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            const denied = code === "EACCES" || code === "EPERM";
            res.writeHead(denied ? 403 : 400).end(JSON.stringify({
              error: denied ? "Pasa 没有权限访问该目录。" : "目录不存在或无法打开，请检查路径。",
            }));
          }
          return;
        }
        if (req.method === "GET" && path === "/api/models" && admin?.models) {
          try {
            res.end(JSON.stringify(await admin.models(url.searchParams.get("runtime") ?? "")));
          } catch {
            res.writeHead(503).end("{}");
          }
          return;
        }
        if (req.method === "GET" && path === "/api/webhooks" && admin?.webhooks) {
          res.end(JSON.stringify(admin.webhooks.snapshot()));
          return;
        }
        if (req.method === "GET" && path === "/api/settings" && admin) {
          res.end(JSON.stringify(admin.read()));
          return;
        }
        if (req.method === "GET" && path === "/api/memory" && controls) {
          res.end(JSON.stringify(controls.memory.list()));
          return;
        }
        if (req.method === "POST" && ["/api/messages", "/api/webhooks", "/api/mesh", "/api/pack", "/api/directories", "/api/wechat", "/api/settings", "/api/schedules", "/api/updates", "/api/autostart", "/api/apply", "/api/stop", "/api/observation", "/api/session", "/api/memory", "/api/memory/review", "/api/debug"].includes(path)) {
          if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new TypeError();
          const settings = path === "/api/settings";
          const limit = settings ? 1024 * 1024 : 64_000;
          let size = 0;
          let body = "";
          req.setEncoding("utf8");
          for await (const chunk of req) {
            size += settings ? Buffer.byteLength(chunk) : chunk.length;
            if (size > limit) throw new TypeError();
            body += chunk;
          }
          const input: unknown = JSON.parse(body || "{}");
          if (path === "/api/stop") {
            if (req.headers.origin !== origin || url.search) { res.writeHead(403).end("{}"); return; }
            if (!admin?.stop) { res.writeHead(404).end("{}"); return; }
            if (!input || typeof input !== "object" || Object.keys(input).length !== 1 ||
                !("instanceId" in input) || typeof input.instanceId !== "string") throw new TypeError();
            // A confirmation opened before a reload must never stop the replacement service.
            if (input.instanceId !== service.instanceId) {
              res.writeHead(409).end(JSON.stringify({ error: "服务已切换，请刷新后再试。" }));
              return;
            }
            if (!service.stopping) {
              try { admin.stop(); }
              catch (error) {
                res.writeHead(409).end(JSON.stringify({ error: error instanceof Error ? error.message : "无法停止服务。" }));
                return;
              }
              service.stopping = true;
              for (const stream of streams) stream.write(stoppingEvent);
            }
            res.writeHead(202).end(JSON.stringify({ stopping: true }));
            return;
          }
          if (service.stopping) { res.writeHead(409).end(JSON.stringify({ error: "服务正在停止。" })); return; }
          if (path === "/api/webhooks") {
            if (req.headers.origin !== origin || url.search) { res.writeHead(403).end("{}"); return; }
            if (!admin?.webhooks) { res.writeHead(404).end("{}"); return; }
            try { res.end(JSON.stringify(admin.webhooks.manage(input))); }
            catch (error) {
              res.writeHead(400).end(JSON.stringify({ error: error instanceof TypeError ? error.message : "Webhook unavailable / Webhook 不可用" }));
            }
            return;
          }
          if ((path === "/api/mesh" || path === "/api/pack")) {
            if (req.headers.origin !== origin || url.search) { res.writeHead(403).end("{}"); return; }
            if (!admin?.pack) { res.writeHead(404).end("{}"); return; }
            try {
              res.end(JSON.stringify(await admin.pack.act(input)));
              refresh();
            } catch (e) {
              const err = e instanceof Error && "errorCode" in e
                ? { errorCode: e.errorCode, error: e.message } : { errorCode: "unavailable" };
              res.writeHead(400).end(JSON.stringify(err));
            }
            return;
          }
          if (path === "/api/observation") {
            if (req.headers.origin !== origin || url.search) { res.writeHead(403).end("{}"); return; }
            if (!admin?.observation) { res.writeHead(404).end("{}"); return; }
            try {
              await admin.observation.configure(input);
              res.end("{}");
              refresh();
            } catch {
              res.writeHead(400).end(JSON.stringify({ error: "无法修改 Hook，请检查运行时配置文件和写入权限。" }));
            }
            return;
          }
          if (path === "/api/directories") {
            if (!admin?.createDirectory) { res.writeHead(404).end("{}"); return; }
            const { path: parent, name } = input as Record<string, unknown>;
            if (typeof parent !== "string" || typeof name !== "string") throw new TypeError();
            try {
              const created = await admin.createDirectory(parent, name);
              res.writeHead(201).end(JSON.stringify(created));
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              const denied = code === "EACCES" || code === "EPERM" || code === "EROFS";
              res.writeHead(code === "EEXIST" ? 409 : denied ? 403 : 400).end(JSON.stringify({
                error: code === "EEXIST" ? "这里已经有同名文件或文件夹，请换个名字。"
                  : denied ? "无法在这里创建文件夹，请检查写入权限。"
                  : error instanceof TypeError ? error.message : "新建失败，请检查所在目录和文件夹名称。",
              }));
            }
            return;
          }
          if (path === "/api/autostart") {
            if (req.headers.origin !== origin || url.search) {
              res.writeHead(403).end("{}");
              return;
            }
            if (!admin?.autostart) { res.writeHead(404).end("{}"); return; }
            if (!input || typeof input !== "object" || Object.keys(input).length !== 1
                || !("enabled" in input) || typeof input.enabled !== "boolean") {
              res.writeHead(400).end(JSON.stringify({ error: "invalid" }));
              return;
            }
            try {
              res.end(JSON.stringify(admin.autostart.set(input.enabled)));
            } catch {
              res.writeHead(400).end(JSON.stringify({ error: "autostart" }));
            }
            refresh();
            return;
          }
          if (path === "/api/updates") {
            if (req.headers.origin !== origin || url.search) {
              res.writeHead(403).end("{}");
              return;
            }
            if (!admin?.updates) { res.writeHead(404).end("{}"); return; }
            if (!updateAction(input)) {
              res.writeHead(400).end(JSON.stringify({ error: "请选择更新方式或明确的版本号。" }));
              return;
            }
            try {
              res.end(JSON.stringify(await admin.updates(input)));
            } catch (error) {
              res.writeHead(400).end(JSON.stringify({ error: error instanceof TypeError ? error.message : "更新未完成，请检查服务与更新源。" }));
            }
            refresh();
            return;
          }
          if (path === "/api/wechat") {
            if (!admin?.wechat || req.headers.origin !== origin || url.search) {
              res.writeHead(403).end("{}");
              return;
            }
            const abort = new AbortController();
            res.on("close", () => abort.abort());
            try {
              const { status, id, accountId, ownerId, qr } = await admin.wechat(input, abort.signal);
              // Only send QR pixels or the confirmed address to the local page.
              let pixels: string[] | undefined;
              if (qr) {
                const code = qrcode(0, "M");
                code.addData(qr);
                code.make();
                const size = code.getModuleCount();
                pixels = Array.from({ length: size }, (_, row) =>
                  Array.from({ length: size }, (_, col) => code.isDark(row, col) ? "1" : "0").join(""));
              }
              res.end(JSON.stringify({ status, id, accountId, ownerId, pixels }));
            } catch (error) {
              res.writeHead(400).end(JSON.stringify({ error: error instanceof TypeError ? error.message : "微信连接失败，请重新扫码。" }));
            }
            return;
          }
          if (path === "/api/debug") {
            if (req.headers.origin !== origin || url.search) {
              res.writeHead(403).end("{}");
              return;
            }
            const debug = controls?.debug;
            if (!debug) { res.writeHead(404).end("{}"); return; }
            if (!input || typeof input !== "object" || !("action" in input)) throw new TypeError();
            const args = Object.keys(input).length;
            if (input.action === "set" && args === 2 && "enabled" in input && typeof input.enabled === "boolean") {
              debug.setEnabled(input.enabled);
              refresh();
              res.end(JSON.stringify({ enabled: debug.enabled, persistent: debug.persistent }));
            } else if ((input.action === "read" || input.action === "observation") && args === 3 && "traceId" in input && "spanId" in input
                && typeof input.traceId === "string" && input.traceId && typeof input.spanId === "string" && input.spanId) {
              const turn = input.action === "read" ? debug.read(input.traceId, input.spanId)
                : debug.observation?.(input.traceId, input.spanId);
              res.end(JSON.stringify({ turn: turn ?? null }));
            } else throw new TypeError();
            return;
          }
          if (path === "/api/session") {
            if (!controls || !input || typeof input !== "object" || Object.keys(input).length !== 1 ||
                !("action" in input) || (input.action !== "interrupt" && input.action !== "new")) throw new TypeError();
            if (input.action === "new" && waiting.size) {
              res.writeHead(409).end(JSON.stringify({ error: "仍有网页消息排队，请等待处理完成。" }));
              return;
            }
            try {
              // Control operations must not wait in the same queue as the turn being interrupted.
              controls.session(input.action);
              refresh();
              res.end("{}");
            } catch {
              const error = input.action === "interrupt" ? "当前没有可中断的前台对话" : "请先中断当前对话";
              res.writeHead(409).end(JSON.stringify({ error }));
            }
            return;
          }
          if (path === "/api/memory/review") {
            if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length) throw new TypeError();
            try {
              if (!controls?.memory.review) throw new TypeError();
              res.end(JSON.stringify(controls.memory.review()));
              refresh();
            } catch {
              res.writeHead(409).end(JSON.stringify({ error: "当前运行时不支持立即整理" }));
            }
            return;
          }
          if (path === "/api/memory") {
            if (!controls) throw new TypeError();
            try {
              const result = controls.memory.save(input);
              refresh();
              res.end(JSON.stringify(result));
            } catch (error) {
              res.writeHead(400).end(JSON.stringify({ error: error instanceof TypeError ? error.message : "无法保存记忆" }));
            }
            return;
          }
          if (path !== "/api/messages") {
            if (!admin) throw new TypeError();
            const apply = path === "/api/apply";
            try {
              if (apply) {
                if (waiting.size) throw new Error("仍有网页消息排队，请等待处理完成。");
                admin.apply();
                res.writeHead(202).end("{}");
              } else if (path === "/api/schedules") {
                if (!admin.schedule) throw new TypeError("当前实例不支持定时任务");
                res.end(JSON.stringify(admin.schedule(input)));
                refresh();
              } else {
                res.end(JSON.stringify(admin.save(input)));
                refresh();
              }
            } catch (error) {
              res.writeHead(apply ? 409 : 400).end(JSON.stringify({
                error: error instanceof Error ? error.message : "设置无效",
              }));
            }
            return;
          }
          const { id, text, workerCwd } = input as Record<string, unknown>;
          if (typeof text !== "string" || !text.trim() || typeof id !== "string"
              || !/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new TypeError();
          if (!messages.has(id) && !waiting.has(id)) {
            let cwd: string | undefined;
            if (workerCwd !== undefined) {
              try {
                if (!admin?.workerDirectory || typeof workerCwd !== "string") throw new TypeError("请选择有效的工作目录。");
                cwd = admin.workerDirectory(text.trim(), workerCwd);
              } catch (error) {
                res.writeHead(400).end(JSON.stringify({ error: error instanceof Error ? error.message : "请重新选择工作目录。" }));
                return;
              }
            }
            const msg: ChannelMessage = { id, text: text.trim(), address, from: { ...instance, externalUserId: "local" },
              ...(cwd && { workerCwd: cwd }) };
            const at = Date.now();
            waiting.set(id, at);
            record({ id, at, role: "user", channel: "web", peer: "本机", text: msg.text, status: "pending" });
            incoming.emit("message", msg);
          }
          res.writeHead(202).end(JSON.stringify({ id }));
          return;
        }
        res.writeHead(404).end("{}");
      } catch {
        res.writeHead(400).end("{}");
      }
    });

    ctx.onDispose(async () => {
      waiting.clear();
      if (!controls?.history) messages.clear();
      for (const stream of streams) stream.end();
      if (!server.listening) return;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    });
    ctx.provide(webConsoleKey, {
      refresh, record,
      async start(readState, settings, actions) {
        admin = settings;
        controls = actions;
        snapshot = readState;
        if (actions?.history) {
          // A linked IM may have recorded messages before the HTTP server starts.
          const early = messages;
          messages = actions.history;
          for (const row of early.values()) record(row);
        }
        await Promise.all([...assets].map(async ([path, [file]]) => {
          contents.set(path, await readFile(new URL("../public/" + file, import.meta.url)));
        }));
        const host = admin?.access?.host ?? "127.0.0.1";
        server.listen(port, host);
        await once(server, "listening");
        const bound = server.address();
        if (!bound || typeof bound === "string") throw new Error("Invalid Web address");
        boundPort = bound.port;
        return "http://" + host + ":" + boundPort;
      },
    });
    ctx.provide(key, {
      instance, capabilities: { acknowledgements: false, replyTo: true, suggestedReplies: "draft" },
      async *receive(signal, _onReady, onAccepted) {
        if (onAccepted) incoming.on("message", onAccepted);
        try {
          for await (const [message] of on(incoming, "message", { signal })) {
            yield message as ChannelMessage;
            // The host skips an ID it already processed before a restart, without recording a receipt.
            if (waiting.delete(message.id)) {
              messages.delete(message.id);
              refresh();
            }
          }
        } catch (error) {
          if (!signal.aborted) throw error;
        } finally {
          if (onAccepted) incoming.off("message", onAccepted);
        }
      },
      async send(target, reply: ChannelReply & Partial<Pick<WebMessage, "id" | "status" | "durationMs">>) {
        if (target.channelId !== instance.channelId || target.accountId !== instance.accountId
            || target.conversationId !== address.conversationId || target.tenantId !== undefined) {
          throw new Error("Unknown Web conversation");
        }
        record({
          ...reply, id: reply.id ?? "out:" + randomUUID(), at: Date.now(), role: reply.role ?? "pa",
          channel: "web", peer: "本机", status: reply.status ?? "sent",
        });
      },
    });
  },
});
