import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import type { KernelConfig, PluginConfig } from "@pasa/kernel";
import { defaultIm, imFromPlugin, imPluginConfig, missingEnv, parseIm, type ImSettings } from "@pasa/channels-im";
import { avatars } from "@pasa/channel-web";
import { defaultDailyMemory, parseStartupPrompt, type DailyMemorySettings } from "@pasa/core";
import { parseSchedules, type Schedule } from "./schedules.js";
import { missing, parseConnections, destinations, type Connection } from "./connections.js";
import { runtimeSelection, type RuntimeModelCatalog, type RuntimeSelection } from "@pasa/types";
import { expandHome } from "./directories.js";
import { runtimeCatalog, workerDirectory, workerRoot, workersPlugin, type Worker } from "@pasa/executor-workers";

export { avatars };
type Portrait = { avatar?: typeof avatars[number] };
type WorkerSettings = Worker & Portrait;
type RealRuntime = keyof typeof runtimeCatalog;
interface PaSettings extends RuntimeSelection, Portrait {
  runtime: "inherit" | RealRuntime;
  cwd: string;
}

export interface Settings {
  pa: PaSettings;
  shadowRuntime: PaSettings["runtime"];
  paPrompt: string;
  shadowPrompt: string;
  dailyMemory: DailyMemorySettings;
  schedules: Schedule[];
  /** Keep the original profile binding for older single-channel databases. */
  im: ImSettings;
  connections: Connection[];
  notifyId: string;
  workers: WorkerSettings[];
  defaultWorker: string;
  shadow: RuntimeSelection & Portrait & {
    reactive: boolean;
    proactive: boolean;
    shareActivity: boolean;
    timeoutMs: number;
    intervalMs: number;
    cooldownMs: number;
    dailyBudget: number;
  };
}

const builtin: Worker = { id: "default", name: "General assistant", runtime: "inherit", cwd: "", instructions: "", timeoutMs: 0 };
const props = (plugin?: PluginConfig) => (plugin?.config ?? {}) as Record<string, unknown>;

function isReal(runtime: unknown): runtime is RealRuntime {
  return typeof runtime === "string" && Object.hasOwn(runtimeCatalog, runtime);
}

function validateSelection(runtime: string, selection: RuntimeSelection) {
  if (!selection.model && !selection.effort) return;
  if (!isReal(runtime)) throw new TypeError("此运行时没有提供模型设置");
  runtimeCatalog[runtime].models.validate(selection);
}

function describePa(plugin?: PluginConfig) {
  const runtime = plugin?.id.slice("runtime-".length) ?? "custom";
  const cwd = isReal(runtime) ? props(plugin).cwd : undefined;
  return { runtime, cwd: typeof cwd === "string" ? cwd : "" };
}

function checkedDirectory(path: string, role: string) {
  if (!path) return "";
  const cwd = expandHome(path);
  try {
    if (cwd.trim() && statSync(cwd).isDirectory()) return cwd;
  } catch { /* Hide native filesystem diagnostics. */ }
  throw new TypeError(role + " 工作目录不存在或不可访问");
}

// A legacy client may post an entire role without its saved appearance.
function portrait(role: Portrait, previous?: Portrait): Portrait {
  if ("avatar" in role && (!role.avatar || !avatars.includes(role.avatar))) {
    throw new TypeError("请选择预置的头像");
  }
  const avatar = role.avatar ?? previous?.avatar;
  return avatar ? { avatar } : {};
}

function parsePa(value: unknown, plugin?: PluginConfig, previous?: PaSettings): PaSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !["runtime", "cwd", "model", "effort", "avatar"].includes(key))) {
    throw new TypeError("请检查 PA 运行时、工作目录和模型设置");
  }
  const role = value as PaSettings;
  const { runtime, cwd } = role;
  if ((runtime !== "inherit" && !isReal(runtime)) || typeof cwd !== "string") {
    throw new TypeError("请检查 PA 运行时和工作目录");
  }
  const template = describePa(plugin);
  if (runtime !== "inherit" && !isReal(template.runtime)
      && template.runtime !== "fake-echo" && template.runtime !== "fake-stream") {
    throw new TypeError("当前启动模板不支持切换 PA 运行时");
  }
  if (cwd && runtime === "inherit" && !isReal(template.runtime)) {
    throw new TypeError("仅真实内置 PA 运行时支持设置工作目录");
  }
  const selection = runtimeSelection(value);
  validateSelection(runtime === "inherit" ? template.runtime : runtime, selection);
  return { runtime, cwd: checkedDirectory(cwd, "PA"), ...selection, ...portrait(role, previous) };
}

function configurePa(plugin: PluginConfig, pa: PaSettings): PluginConfig {
  if (pa.runtime === "inherit") {
    return pa.cwd ? { ...plugin, config: { ...props(plugin), cwd: pa.cwd } } : plugin;
  }
  // An explicit selection gets the built-in defaults, never the template's launcher or credentials.
  const cwd = pa.cwd || describePa(plugin).cwd;
  const config = {
    ...(pa.runtime === "deepseek" && { provider: "deepseek-account" }),
    ...(cwd && { cwd }),
  };
  return { ...plugin, id: `runtime-${pa.runtime}`, config };
}

// A portrait is a console preference. Never include it in the executor's config or roster.
function executionWorkers(workers: WorkerSettings[]): Worker[] {
  return workers.map(({ avatar, ...worker }) => worker);
}

// Old forms may omit either live setting. Match by member ID and keep a stable
// order so editing a portrait after the review switch does not request reload.
function liveWorkerSettings(member: WorkerSettings, previous?: WorkerSettings) {
  const memoryReview = member.memoryReview ?? previous?.memoryReview;
  return { ...portrait(member, previous), ...(memoryReview !== undefined && { memoryReview }) };
}

// A Web form and PA can edit different fields without replaying stale values.
function parseDailyMemory(input: unknown, previous = defaultDailyMemory) {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some(key => key !== "time" && key !== "prompt")) {
    throw new TypeError("请检查记忆整理设置");
  }
  const { time, prompt } = { ...previous, ...input };
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new TypeError("记忆整理时间须使用 24 小时制（HH:mm）");
  }
  if (typeof prompt !== "string" || prompt.length > 4000 || prompt.includes("\0")) {
    throw new TypeError("记忆整理要求须为最多 4000 个字符的文本");
  }
  return { time, prompt: prompt.trim() ? prompt : "" };
}

function parse(input: unknown, plugin?: PluginConfig, fallback?: Settings): Settings {
  const {
    pa = fallback?.pa ?? { runtime: "inherit", cwd: "" },
    shadowRuntime = fallback?.shadowRuntime ?? "inherit",
    connections = fallback?.connections ?? [], notifyId = fallback?.notifyId,
    paPrompt = fallback?.paPrompt ?? "", shadowPrompt = fallback?.shadowPrompt ?? "",
    dailyMemory = {}, schedules = fallback?.schedules ?? [], im, workers, defaultWorker, shadow,
  } = input as Settings;
  if (shadowRuntime !== "inherit" && !isReal(shadowRuntime)) {
    throw new TypeError("请选择影子运行时或跟随 PA");
  }
  const choice = parsePa(pa, plugin, fallback?.pa);
  const runtime = choice.runtime === "inherit" ? describePa(plugin).runtime : choice.runtime;
  const previousRuntime = fallback?.pa.runtime === "inherit" ? describePa(plugin).runtime : fallback?.pa.runtime;
  // Do not carry unchanged selections to a different provider.
  function dependent(role: RuntimeSelection, selected: string, previous?: RuntimeSelection) {
    const selection = runtimeSelection(role);
    if (selected === "inherit" && previousRuntime !== runtime && previous
        && selection.model === previous.model && selection.effort === previous.effort) return {};
    validateSelection(selected === "inherit" ? runtime : selected, selection);
    return selection;
  }
  const shadowChoice = dependent(shadow, shadowRuntime, fallback?.shadow);
  if (Array.isArray(workers)) {
    for (const worker of workers) parseStartupPrompt(worker?.instructions, "Worker");
  }
  try {
    workersPlugin.prepare({ workers: executionWorkers(workers), defaultWorker });
  } catch {
    throw new TypeError("请检查 Worker 的唯一 ID、名称、运行时、目录、超时及默认成员");
  }
  const { reactive, proactive, shareActivity, timeoutMs, intervalMs, cooldownMs, dailyBudget } = shadow;
  const valid = (n: number, min = 0, max = 2147483647) => Number.isInteger(n) && n >= min && n <= max;
  if (![reactive, proactive, shareActivity].every(flag => typeof flag === "boolean")
      || !valid(timeoutMs, 1000, 180000) || !valid(intervalMs) || !valid(cooldownMs)
      || !valid(dailyBudget, 0, 1000)) throw new TypeError("请检查 Shadow 开关、超时、检查间隔、冷却和每日预算");
  // Older Web clients post the whole list without the avatar field. Match by ID, never position.
  const prior = new Map(fallback?.workers.map(w => [w.id, w]));
  const links = parseConnections(parseIm(im), connections, notifyId);
  const targets = destinations(links);
  const priorTargets = fallback && destinations(fallback);
  const rules = parseSchedules(schedules).map(rule => {
    const recipients = rule.recipients;
    if (!recipients) return rule;
    const previous = fallback?.schedules.find(r => r.id === rule.id);
    if (previous && JSON.stringify(previous.recipients) === JSON.stringify(recipients)
        && recipients.some(id => {
          const old = priorTargets?.get(id), next = targets.get(id);
          return old && (!next || identity(old) !== identity(next));
        })) {
      // Never retarget a saved rule just because an alias changed hands.
      const { recipients: removed, ...rest } = rule;
      return { ...rest, enabled: false };
    }
    if (recipients.some(id => id !== "web" && !targets.has(id))) throw new TypeError("请选择已连接并共享上下文的收件人");
    return rule;
  });
  return {
    dailyMemory: parseDailyMemory(dailyMemory, fallback?.dailyMemory),
    schedules: rules,
    pa: choice, shadowRuntime, ...links, defaultWorker,
    workers: workers.map(member => {
      const { avatar, memoryReview, model, effort, ...worker } = member;
      const old = prior.get(worker.id);
      const selection = dependent(member, worker.runtime, old);
      return { ...worker, cwd: checkedDirectory(worker.cwd, "Worker"), ...selection, ...liveWorkerSettings(member, old) };
    }),
    paPrompt: parseStartupPrompt(paPrompt, "PA"), shadowPrompt: parseStartupPrompt(shadowPrompt, "Shadow"),
    shadow: { reactive, proactive, shareActivity, timeoutMs, intervalMs, cooldownMs, dailyBudget,
      ...shadowChoice, ...portrait(shadow, fallback?.shadow) },
  };
}

function initial(plugins: readonly PluginConfig[]): Settings {
  const enabled = plugins.filter(p => p.enabled !== false);
  const channels = enabled.filter(p => p.id.startsWith("channel-") && p.id !== "channel-web");
  const im = channels[0];
  const goals = enabled.find(p => p.id === "shadow-goals");
  const workers = props(enabled.find(p => p.id === "executor-workers"));
  const pa = props(enabled.find(p => p.id === "assistant"));
  const plugin = enabled.find(p => p.id.startsWith("runtime-"));
  return parse({
    pa: { runtime: "inherit", cwd: "", ...runtimeSelection(pa.paSelection ?? {}) },
    paPrompt: pa.paPrompt, shadowPrompt: pa.shadowPrompt,
    im: im ? imFromPlugin(im.id, im.config) : defaultIm,
    connections: channels.slice(1).map(p => ({
      id: p.id, label: "", isolated: false, im: imFromPlugin(p.id, p.config),
    })),
    workers: workers.workers ?? [builtin], defaultWorker: workers.defaultWorker ?? builtin.id,
    shadow: {
      ...runtimeSelection(pa.shadowSelection ?? {}),
      proactive: !!goals, reactive: pa.reactive ?? true, shareActivity: pa.shareActivity ?? false,
      timeoutMs: pa.timeoutMs ?? 45000, intervalMs: props(goals).intervalMs ?? 5000,
      cooldownMs: props(goals).cooldownMs ?? 60000, dailyBudget: props(goals).dailyBudget ?? 20,
    },
  }, plugin);
}

function identity(im: ImSettings) {
  return JSON.stringify([im.channel, im.accountId, im.tenantId, im.ownerId, im.conversationId]);
}

/** The checked-in example is a template. Edits stay in a local sidecar. */
export class Preferences {
  readonly file: string;
  readonly allowsManagement: boolean;
  readonly base: Settings;
  active: Settings;
  revision = 0;
  private saved: Settings;
  private readonly generalAssistantId?: string;
  private error?: string;
  private readonly paPlugin: PluginConfig | undefined;

  constructor(private readonly source: KernelConfig, private readonly web: boolean) {
    const runtimes = source.plugins.filter(p => p.enabled !== false && p.id.startsWith("runtime-"));
    this.paPlugin = runtimes.length === 1 ? runtimes[0] : undefined;
    const store = props(source.plugins.find(p => p.id === "store-sqlite")).path ?? ".pasa/pasa.sqlite";
    this.file = store === ":memory:" ? "" : store + ".settings.json";
    this.allowsManagement = props(source.plugins.find(p => p.id === "assistant" && p.enabled !== false)).allowModelDispatch !== false;
    this.base = initial(source.plugins);
    this.saved = this.base;
    if (this.file && existsSync(this.file)) {
      try {
        this.saved = parse(JSON.parse(readFileSync(this.file, "utf8")), this.paPlugin, this.base);
      } catch {
        if (!web) throw new Error("本地设置读取失败 " + this.file);
        this.error = "本地设置无效，已回到模板。请检查 " + this.file;
      }
    }
    // Identify the template's General assistant once. The default assignee
    // and the display name may change, and old saved teams may omit it.
    const general = this.base.workers.find(w => (w.id === builtin.id || w.id === "general")
      && (w.name === builtin.name || w.name === "通用助手"));
    if (general && this.saved.workers.some(w => w.id === general.id)) this.generalAssistantId = general.id;
    this.active = this.saved;
    if (web && missing(this.saved).length) {
      const im = missingEnv(this.saved.im).length ? defaultIm : this.saved.im;
      const connections = this.saved.connections.filter(c => !missingEnv(c.im).length);
      const notifyId = this.saved.notifyId === "primary" && im.channel !== "none"
        || connections.some(c => c.id === this.saved.notifyId) ? this.saved.notifyId : "web";
      this.active = { ...this.saved, im, connections, notifyId, schedules: [] };
    }
  }

  async models(runtime: string): Promise<RuntimeModelCatalog> {
    if (!isReal(runtime)) return { models: [] };
    const template = this.paPlugin && this.saved.pa.runtime === "inherit"
      && runtime === describePa(this.paPlugin).runtime ? configurePa(this.paPlugin, this.saved.pa) : undefined;
    return runtimeCatalog[runtime].models.list(template?.config);
  }

  read() {
    const paTemplate = describePa(this.paPlugin);
    const template = resolve(paTemplate.cwd);
    const pa = resolve(this.saved.pa.cwd || template);
    const activeRoot = this.active.pa.cwd || template;
    const activeWorkers = Object.fromEntries(this.active.workers.filter(w => !w.webSearch)
      .map(w => [w.id, workerDirectory(activeRoot, w)]));
    return {
      ...(!this.file && props(this.paPlugin).demo === true && { preview: true }),
      revision: this.revision, settings: structuredClone(this.saved), active: this.active, profile: this.file || "临时配置",
      paTemplate, generalAssistantId: this.generalAssistantId,
      workspaces: { pa, template, workers: workerRoot(pa), activeWorkers, separator: sep },
      promptDefaults: {
        pa: this.base.paPrompt, shadow: this.base.shadowPrompt,
        workers: this.base.workers.map(({ id, instructions }) => ({ id, instructions })),
      },
      pending: JSON.stringify(this.saved) !== JSON.stringify(this.active),
      missingEnv: missing(this.saved), error: this.error,
    };
  }

  save(value: unknown) {
    const settings = parse(value, this.paPlugin, this.saved);
    if (this.generalAssistantId && !settings.workers.some(w => w.id === this.generalAssistantId)) {
      throw new TypeError("不能移除通用助手或更改其成员 ID");
    }
    if (settings.shadow.intervalMs > 0 && settings.shadow.intervalMs < 1000) {
      throw new TypeError("自动巡查间隔最短为 1 秒，填 0 仅手动检查");
    }
    // A channel rebind must not redirect reminders to the new recipient.
    if (identity(settings.im) !== identity(this.saved.im)) {
      settings.schedules = settings.schedules.map(rule => ({ ...rule, enabled: false }));
    }
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = this.file + "." + randomUUID();
      writeFileSync(temp, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
      renameSync(temp, this.file);
    }
    delete this.error;
    // The clock reads active settings on each tick. Apply only live fields here.
    const members = new Map(settings.workers.map(w => [w.id, w]));
    const apply = <T extends Portrait>(role: T, avatar: Portrait["avatar"]) =>
      avatar && avatar !== role.avatar ? { ...role, avatar } : role;
    this.active = {
      ...this.active,
      dailyMemory: settings.dailyMemory,
      pa: apply(this.active.pa, settings.pa.avatar),
      shadow: apply(this.active.shadow, settings.shadow.avatar),
      workers: this.active.workers.map(worker => {
        const next = members.get(worker.id);
        if (!next) return worker;
        const { avatar, memoryReview, ...role } = worker;
        return { ...role, ...liveWorkerSettings(next, worker) };
      }),
    };
    this.saved = settings;
    this.revision++;
    return this.read();
  }

  // Live edits share validation and storage with Web. Activate only the edited
  // field, so a pending runtime or channel change never takes effect by accident.
  update<K extends "dailyMemory" | "schedules" | "paPrompt" | "shadowPrompt" | "workers">(key: K, value: Settings[K]) {
    if (this.error || identity(this.active.im) !== identity(this.saved.im)
        || (key === "schedules" && JSON.stringify(this.active.connections) !== JSON.stringify(this.saved.connections))
        || JSON.stringify(this.active[key]) !== JSON.stringify(this.saved[key])) {
      throw new TypeError("这项设置正在等待重载，请先完成或撤销已有修改");
    }
    this.save({ ...this.saved, [key]: value });
    this.active = { ...this.active, [key]: this.saved[key] };
    return this.active[key];
  }

  activate() {
    parsePa(this.saved.pa, this.paPlugin);
    for (const worker of this.saved.workers) checkedDirectory(worker.cwd, "Worker");
    const names = missing(this.saved);
    if (names.length) throw new Error("请设置环境变量并重启服务 " + names.join("、"));
    delete this.error;
    this.active = this.saved;
  }

  rollback(previous: Settings) {
    this.active = previous;
    this.error = "新设置启动失败，已回到上一份可用配置。请检查目录、端口与运行时。";
  }

  /** The inherited text adapter needs a fresh process. Keep the launcher out of the Worker roster and profile. */
  restrictedLauncher() {
    const plugin = this.paPlugin && configurePa(this.paPlugin, this.active.pa);
    const { runtime } = describePa(plugin);
    const { command, provider } = props(plugin);
    return {
      ...(isReal(runtime) && typeof command === "string" && { command }),
      ...(runtime === "deepseek" && typeof provider === "string" && { provider }),
    };
  }

  build(): KernelConfig {
    const { im, workers, defaultWorker, shadow, paPrompt, shadowPrompt } = this.active;
    const { reactive, shareActivity, timeoutMs, intervalMs, cooldownMs, dailyBudget } = shadow;
    const plugins: PluginConfig[] = [];
    const paSelection = runtimeSelection(this.active.pa);
    const shadowSelection = runtimeSelection(shadow, this.active.shadowRuntime === "inherit" ? paSelection : undefined);
    const separate = identity(im) !== identity(this.base.im);
    const suffix = createHash("sha256").update(identity(im)).digest("hex").slice(0, 16);
    function storage(config: Record<string, unknown>, fallback: string) {
      const path = config.path ?? fallback;
      return separate && path !== ":memory:" ? { ...config, path: path + "." + suffix } : config;
    }
    const inheritedCwd = this.active.pa.cwd || describePa(this.paPlugin).cwd;
    let goals: PluginConfig | undefined;
    for (const item of this.source.plugins) {
      if (item.enabled === false) continue;
      const { id } = item;
      if (id.startsWith("channel-") && id !== "channel-web") continue;
      if (item === this.paPlugin) plugins.push(configurePa(item, this.active.pa));
      else if (id === "shadow-goals") goals = item;
      else if (id === "executor-local" || id === "executor-workers") {
        plugins.push({ id: "executor-workers", config: {
          workers: executionWorkers(workers), defaultWorker, ...(inheritedCwd && { inheritedCwd }),
          ...((paSelection.model || paSelection.effort) && { inheritedSelection: paSelection }),
        } });
      } else if (id === "assistant") {
        const { paSelection: _pa, shadowSelection: _shadow, ...config } = props(item);
        plugins.push({ ...item, config: {
          ...config, reactive, shareActivity, timeoutMs,
          ...((paSelection.model || paSelection.effort) && { paSelection }),
          ...((shadowSelection.model || shadowSelection.effort) && { shadowSelection }),
          ...((paPrompt || "paPrompt" in config) && { paPrompt }),
          ...((shadowPrompt || "shadowPrompt" in config) && { shadowPrompt }),
        } });
      } else if (id === "store-sqlite") {
        plugins.push({ ...item, config: storage(props(item), ".pasa/pasa.sqlite") });
      } else plugins.push(item);
    }
    if (this.active.shadowRuntime !== "inherit") {
      plugins.push({ id: "shadow-runtime", config: { runtime: this.active.shadowRuntime, cwd: inheritedCwd } });
    }
    if (shadow.proactive) {
      plugins.push({ id: "shadow-goals", config: storage({
        ...props(goals), intervalMs, cooldownMs, dailyBudget,
      }, ".pasa/goals.sqlite") });
    }
    const channel = imPluginConfig(im);
    if (channel) plugins.push(channel);
    // With linked IMs, a headless host still uses the local inbox and the
    // original database binding. The HTTP listener only starts with Web.
    const localInbox = this.web || (!channel && this.active.connections.length > 0);
    if (localInbox && !plugins.some(p => p.id === "channel-web")) plugins.push({ id: "channel-web" });
    if (!plugins.some(p => p.id === "shadow-insights")) plugins.push({ id: "shadow-insights" });
    return { schemaVersion: 1, plugins };
  }
}
