import { webhookHost } from "./webhooks.js";
import { randomUUID } from "node:crypto";
import { runningVersion } from "./npm-install.js";
import { hubCommand } from "./hub.js";
import { stopService } from "./stop.js";
import { Updates } from "./updates.js";
import { createInterface } from "node:readline";
import { setImmediate as yieldToWorkers } from "node:timers/promises";
import { type AssistantReply, ShadowInbox, assistantKey, createAssistantPlugin, corePlugin, sessionObserverPlugin, shadowTriggersPlugin } from "@pasa/core";
import { packExecutorKey, packKey, packPlugin } from "@pasa/pack";
import { runtimeCatalog, workersPlugin } from "@pasa/executor-workers";
import { management, intervene } from "./management.js";
import { reviewSettings, startClock } from "./clock.js";
import { shadowRuntimePlugin, shadowSessionKey } from "./shadow-runtime.js";
import { Preferences } from "./settings.js";
import { createDirectory, listDirectories } from "./directories.js";
import { Autostart, launchProfile } from "./autostart.js";
import { localExecutorPlugin } from "@pasa/executor-local";
import { Kernel, loadConfig } from "@pasa/kernel";
import { echoRuntimePlugin } from "@pasa/runtime-fake-echo";
import { streamRuntimePlugin } from "@pasa/runtime-fake-stream";
import { sqliteStorePlugin } from "@pasa/store-sqlite";
import { RuntimeUnavailableError, conversationStoreKey, debugStoreKey, jobStoreKey } from "@pasa/types";
import { hooksPlugin, nativeHooksPlugin } from "@pasa/observer-hooks";
import { ConsoleAccess, webPlugin } from "@pasa/channel-web";
import { readWebAccess } from "./web-access.js";
import { LinkedHosts } from "./linked-hosts.js";
import { notificationTarget } from "./connections.js";
import { telegramPlugin, feishuPlugin, larkPlugin, WechatLogin, createWechatPlugin } from "@pasa/channels-im";
import { goalsPlugin } from "@pasa/shadow-goals";
import { runChannel, type ConsoleHistory } from "./channel.js";
import { announceStartup, bindOwner, findingText, insightPlugin, startHost } from "./host.js";
import { command, format, summary } from "./commands.js";

function report(error: unknown): void {
  console.error(error instanceof Error ? error.message : error);
  if (error instanceof RuntimeUnavailableError) console.error("运行时已断开。重启 Pasa 后可查看和恢复任务。");
}

async function chat(kernel: Kernel, prefs: Preferences, plugins: readonly string[], autostart: Autostart): Promise<void> {
  const assistant = kernel.get(assistantKey);
  const jobs = kernel.get(jobStoreKey);
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal: interactive });
  const shutdown = new AbortController();
  const quit = () => {
    shutdown.abort();
    input.close();
  };
  input.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  process.on("SIGINT", quit);

  let stopUpdates: (() => Promise<void>) | undefined;
  let stopSchedules: (() => Promise<void>) | undefined;
  try {
    bindOwner(kernel);
    const updates = new Updates(kernel.get(conversationStoreKey), shutdown.signal);
    let currentUserTurn: string | undefined;
    const manage = management(kernel, prefs, plugins, { updates, announce }, {
      autostart, fromUser: id => id === currentUserTurn,
      ...(kernel.has(debugStoreKey) && { debug(enabled) {
        debug?.setEnabled(enabled);
        return debug?.enabled === true;
      } }),
    });
    const inbox = new ShadowInbox();
    function notify(text: string, traceId: string) {
      inbox.receive("pa", traceId, text);
      console.log((interactive ? "\r\x1b[2K" : "") + text);
      if (interactive) input.prompt(true);
    }
    function announce(id: string, reply: AssistantReply) {
      if (reply.quiet) inbox.receive("pa", id, reply.text);
      else notify("PA> " + format(reply), id);
    }
    const debug = startHost(kernel, {
      inbox, announce,
      ...reviewSettings(prefs),
      ...(manage && { manage }),
      followUp: (request, reply) => reply.quiet ? inbox.receive("pa", request.traceId, reply.text) : notify(`PA> [${request.id}] ${format(reply)}`, request.traceId),
      send(job, retry) {
        const text = job.report?.text ?? "暂时没有可确认的结果。";
        inbox.receive("pa", job.traceId, text);
        if (job.report?.quiet) return;
        return new Promise<void>((resolve, reject) => {
          const prefix = interactive ? "\r\x1b[2K" : "";
          process.stdout.write(`${prefix}PA> ${text}\n任务 ${retry?.id ?? job.id}\n`, (error) => {
            if (error) reject(error);
            else resolve();
          });
          if (interactive) input.prompt(true);
        });
      },
      onError(error) {
        report(error);
        process.exitCode = 1;
      },
    }, (finding) => notify("PA> " + findingText(finding), finding.traceId));
    stopUpdates = updates.start(assistant);
    stopSchedules = startClock(kernel, prefs, inbox, announce, shutdown.signal);
    const greet = (reason?: "new") => announceStartup(kernel, shutdown.signal,
      (text, id, _duration, quiet) => announce(id, { text, quiet, jobs: [] }), reason);
    if (interactive) {
      void greet();
      console.log("Pasa · /job 派活 · /help 帮助 · /exit 退出");
      input.setPrompt("你> ");
    }
    for (const job of jobs.list()) {
      if (job.status === "interrupted") console.log(`${summary(job)}  /resume ${job.id}`);
    }
    if (interactive) input.prompt();
    // readline emits lines even while the PA is still processing an earlier turn.
    const accepted: string[] = [];
    input.on("line", raw => {
      const traceId = randomUUID();
      accepted.push(traceId);
      const line = raw.trim();
      if (line && line !== "/exit") inbox.receive("user", traceId, line);
    });
    for await (const raw of input) {
      const line = raw.trim();
      if (shutdown.signal.aborted || line === "/exit") return;
      try {
        const traceId = accepted.shift()!;
        currentUserTurn = traceId;
        const result = line && command(kernel, line, shutdown.signal, traceId, updates);
        const output = typeof result === "string" ? result : await result;
        if (interactive && line === "/new") void greet("new");
        if (output) {
          inbox.receive("pa", traceId, output);
          console.log(output);
          // Piped input can already contain /jobs or /exit. Give the accepted turn a
          // chance to start its workers once the receipt has been printed.
          if (!interactive && typeof result !== "string") await yieldToWorkers();
        }
      } catch (error) {
        if (shutdown.signal.aborted) return;
        report(error);
        if (!interactive) process.exitCode = 1;
      } finally { currentUserTurn = undefined; }
      if (interactive) input.prompt();
    }
    if (!shutdown.signal.aborted) {
      const interrupted = new Promise<void>((resolve) => {
        shutdown.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      await Promise.race([assistant.idle(), interrupted]);
    }
  } finally {
    shutdown.abort();
    await stopUpdates?.();
    await stopSchedules?.();
    input.close();
    process.off("SIGTERM", quit);
    process.off("SIGINT", quit);
  }
}

async function main(): Promise<void> {
  if (process.argv[2] === "--version" || process.argv[2] === "-v") {
    console.log(runningVersion);
    return;
  }
  const args = process.argv.slice(2);
  const flag = args[0] === "hub" && args[1] === "code" ? args[2]
    : args[0] === "--web" || args[0] === "stop" || args[0] === "hub" ? args[1] : args[0];
  if (flag === "--help" || flag === "-h") {
    console.log(args.at(-1) === "zh" ? `Pasa ${runningVersion} · 使用说明
  pasa --demo            免登录打开临时 Web 示例，退出后数据清空
  pasa --web [配置.json]  打开本机控制台，默认使用已登录的 Codex
    --port N             指定端口，0 自动选择空闲端口。使用 0 时不支持登录自启动。
    --password           隐藏输入控制台密码（至少 12 个字符），也可设置 PASA_WEB_PASSWORD。
    --password-file PATH 从单行密码文件读取，适合自启动。不要把密码写在命令行上。
    --host 0.0.0.0       监听全部 IPv4 网卡，必须设密码。默认 127.0.0.1。
    --origin HTTPS地址    只接受指定 HTTPS 反向代理的域名和来源，必须设密码。
  可信内网示例  pasa --web --host 0.0.0.0 --password  （HTTP 未加密，公网请用 HTTPS 代理）
  pasa stop [--port N]   停止指定端口的本机服务，默认 4173。保留登录自启动设置。
  pasa hub [--host HOST] [--port N]  仅启动 Mesh 注册中转中心，默认 127.0.0.1:43940，0 自动选端口。
  pasa hub code HOST[:PORT]  在中心启动目录打印加入码。使用其他节点可达的地址，请保密。
  pasa [配置.json]        启动对话或已配置的 IM
  pasa --version          查看版本
在对话里输入 /help 查看指令，按 Ctrl+C 退出。` : `Pasa ${runningVersion}
  pasa --demo            Try a temporary Web console without signing in. Data resets on exit.
  pasa --web [file.json] Open the local console. Defaults to a signed-in Codex runtime.
    --port N             Override the port. Use 0 for a free port without start at login.
    --password           Prompt for a hidden console password (12+ characters) or set PASA_WEB_PASSWORD.
    --password-file PATH Read one line from a password file for unattended startup.
    --host 0.0.0.0       Listen on all IPv4 interfaces. Password required. Default 127.0.0.1.
    --origin HTTPS_URL   Require this HTTPS reverse proxy origin and a password.
  Private network example  pasa --web --host 0.0.0.0 --password  (plain HTTP, use an HTTPS proxy for internet access)
  pasa stop [--port N]   Stop the local service (default port 4173). Start at login stays unchanged.
  pasa hub [--host HOST] [--port N]  Run only the Mesh registry and relay. Default 127.0.0.1:43940, 0 for a free port.
  pasa hub code HOST[:PORT]  Print a private join code in the hub directory. Use a host reachable by peers.
  pasa [file.json]       Start chat or the configured IM service.
  pasa --version         Print the installed version.
Use /help in chat for commands. Press Ctrl+C to stop. 中文帮助请运行 pasa --help zh`);
    return;
  }
  if (args[0] === "hub") {
    try { await hubCommand(args.slice(1)); }
    catch (error) {
      report(error);
      process.exitCode = 1;
    }
    return;
  }
  if (args[0] === "stop") {
    try { console.log(await stopService(args.slice(1))); }
    catch (error) {
      report(error);
      process.exitCode = 1;
    }
    return;
  }
  const launch = launchProfile(args);
  const { web, profile, port: requestedPort } = launch;
  const config = await loadConfig(profile);
  const withWeb = web || config.plugins.some(p => p.id === "channel-web" && p.enabled !== false);
  const access = await readWebAccess({ ...launch, web: withWeb }).then(options => options && new ConsoleAccess(options));
  const preferences = new Preferences(config, withWeb);
  const autostart = new Autostart(preferences.file, undefined, !!access && !launch.passwordFile);
  const login = new WechatLogin(preferences.file);
  const wechat = createWechatPlugin(login.load.bind(login));
  const history: ConsoleHistory = {};
  let port: number | undefined;
  let fallback: typeof preferences.active | undefined;
  while (true) {
    const links = new LinkedHosts();
    const current = preferences.build();
    const runtime = current.plugins.find(p => p.id.startsWith("runtime-") && p.enabled !== false);
    const pack = preferences.file && packPlugin({
      directory: preferences.file.replace(/\.settings\.json$/, ".pack"),
      receive: !!runtime && preferences.allowsManagement,
      ...(runtime && { runtime: runtime.id.slice("runtime-".length) }),
    });
    const shadowKey = preferences.active.shadowRuntime === "inherit" ? undefined : shadowSessionKey;
    const catalog = [wechat,
      workersPlugin, webPlugin, goalsPlugin, insightPlugin, hooksPlugin, nativeHooksPlugin, telegramPlugin, feishuPlugin, larkPlugin,
      createAssistantPlugin(shadowKey),
      shadowRuntimePlugin, corePlugin, localExecutorPlugin, sqliteStorePlugin, sessionObserverPlugin, shadowTriggersPlugin,
      ...Object.values(runtimeCatalog), echoRuntimePlugin, streamRuntimePlugin,
    ];
    // Only the owner instance has access to Mesh. Isolated IM kernels use the base catalog.
    const store = current.plugins.find(p => p.id === "store-sqlite")?.config as { path?: string } | undefined;
    const hooks = withWeb ? webhookHost(store?.path ?? ".pasa/pasa.sqlite") : undefined;
    const root = pack ? [...catalog.filter(p => p.manifest.id !== "assistant"),
      pack, createAssistantPlugin(shadowKey, packExecutorKey)] : catalog;
    const kernel = new Kernel(hooks ? [...root, hooks.plugin] : root, { requiredPlugins: ["assistant"] });
    const stop = new AbortController();
    let reload = false;
    const close = () => stop.abort();
    try {
      // A reload keeps the actual bound port, including after --port 0.
      const webPort = port ?? requestedPort;
      const plugins = current.plugins.map(p => p.id === "channel-web" && webPort !== undefined
        ? { ...p, config: { port: webPort } } : p);
      if (pack) plugins.push({ id: "pack" });
      if (hooks) plugins.push({ id: hooks.plugin.manifest.id });
      // Keep explicit profile providers intact. Built-in collection stays idle
      // until the owner registers a specific runtime and folder in the console.
      if (!plugins.some(p => ["observer-hooks", "observer-native", "session-observer", "shadow-triggers"].includes(p.id))) {
        plugins.push({ id: "observer-native" }, { id: "session-observer", config: { registered: true } }, { id: "shadow-triggers" });
      }
      const { skippedPlugins, activePlugins } = await kernel.start({ ...current, plugins });
      for (const { error } of skippedPlugins) report(error);
      const channel = plugins.find(p => p.id.startsWith("channel-") && p.id !== "channel-web" && p.id !== "channel-webhook")
        ?? plugins.find(p => p.id === "channel-web");
      if (!channel) return await chat(kernel, preferences, activePlugins, autostart);
      process.once("SIGINT", close);
      process.once("SIGTERM", close);
      await links.start(kernel, current, catalog, preferences.active.connections, stop.signal);
      await runChannel(kernel, activePlugins, channel.id.slice("channel-".length), channel.config, stop.signal, {
        ...(access && { access }),
        ...(kernel.has(packKey) && { pack: kernel.get(packKey) }),
        read: () => preferences.read(),
        directories: listDirectories,
        createDirectory,
        autostart,
        models: runtime => preferences.models(runtime),
        wechat: (input, signal) => login.request(input, signal),
        save: (input) => preferences.save(input),
        schedule: (input) => intervene(preferences, input),
        stop() {
          if (reload || stop.signal.aborted) throw new Error("服务正在重载或停止，请稍后再试。");
          close();
        },
        apply() {
          if (links.busy()) throw new Error("还有独立连接的任务正在处理，请稍后重试");
          const previous = preferences.active;
          preferences.activate();
          fallback = previous;
          reload = true;
          setImmediate(close);
        },
      }, (url) => {
        port = Number(new URL(url).port || 80);
        fallback = undefined;
      }, preferences, port === undefined, {
        history, ...(hooks && { hooks }), extraChannels: links.extraChannels, mirrorStatuses: links.mirrorStatuses,
        notifyId: notificationTarget(preferences.active), headless: !withWeb,
      });
    } catch (error) {
      if (!fallback) throw error;
      preferences.rollback(fallback);
      fallback = undefined;
      reload = true;
      console.warn("加载新配置失败，正在恢复上次设置");
    } finally {
      stop.abort();
      process.off("SIGINT", close);
      process.off("SIGTERM", close);
      try { await links.stop(); } finally { await kernel.stop(); }
    }
    if (!reload) return;
  }
}

main().catch((error: unknown) => {
  if (error instanceof Error && "code" in error && error.code === "EADDRINUSE"
      && "address" in error && (error.address === "127.0.0.1" || error.address === "0.0.0.0") && "port" in error) {
    console.error(`Port ${error.port} is in use. Check for an existing instance first. For a separate database, run pasa --web [file.json] --port 0.
端口 ${error.port} 已占用。请先检查已有实例。使用独立数据库时可运行 pasa --web [配置.json] --port 0。`);
  } else console.error(error);
  process.exitCode = 1;
});
