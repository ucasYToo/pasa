import { cats, themes } from "@pasa/channel-web";
import { runtimeCatalog } from "@pasa/executor-workers";
import type { Preferences, Settings } from "./settings.js";

type Action = Readonly<Record<string, unknown>>;

export function fields(action: Action, allowed: readonly string[]) {
  if (Object.keys(action).some(k => !allowed.includes(k))) throw new TypeError("未知设置项");
}

const shared = ["runtime", "model", "effort", "avatar"];
const scopes = {
  pa: [...shared, "cwd"],
  shadow: [...shared, "reactive", "proactive", "shareActivity", "timeoutMs", "intervalMs", "cooldownMs", "dailyBudget"],
  worker: [...shared, "cwd", "name", "timeoutMs", "memoryReview"],
  defaults: ["defaultWorker", "notifyId"],
};

const avatarCatalog = themes.map(theme =>
  `${theme.zh}/${theme.en}  ${cats.map((cat, i) => `${cat.zh}/${cat.en}=${theme.keys[i]}`).join("  ")}`).join("\n");

export const configurationSkill = `按用户语言回复。首次使用未指定语言时用英语。英文管理操作在 manage 内加 "lang":"en"，中文用 "lang":"zh"。
每日记忆整理由 PA 提炼、影子整理。用 {"op":"dailyMemory","time":"02:30","prompt":"保留未完成事项和关键决定"}。时间为本机 HH:mm，默认 03:00。只填想改的字段，prompt 最多 4000 字，空串恢复默认。用 status 核对，勿另建定时任务。
For daily memory consolidation, use {"op":"dailyMemory","lang":"en","time":"04:00"} to change only the local time. Omit unchanged fields. Use an empty prompt to restore default instructions. Check status to verify.
只关闭某位普通 Worker 的记忆整理用 {"op":"configure","target":"worker:reviewer","changes":{"memoryReview":false}}，把 reviewer 换成实际 ID。true 重新开启。默认开启，单改开关立即生效，保留其他草稿和已有记忆。公开联网查询员始终跳过。用 status 核实。
Use memoryReview to include or exclude one regular Worker from memory review. It defaults to true. Public web search Workers always skip review.
{"op":"recommend"} 只介绍推荐配置。明确采用推荐配置才用 {"op":"setup"}：添加一位审阅搭档 reviewer，保留同 ID 的成员、默认成员、运行时和已有提醒，不开启新提醒。另行要求心跳时用 schedule。
{"op":"configure","target":"pa","changes":{"model":null,"effort":null}} 仅修改指定项，null 代表恢复默认模型或强度。
target 可为 pa、shadow、worker:已有ID、defaults。可改字段 ${JSON.stringify(scopes)}。运行时 inherit 或 ${Object.keys(runtimeCatalog).join(" / ")}，换运行时清除旧模型和强度。工作目录 cwd 必须已存在，空串恢复默认。默认通知 notifyId 仅用已有共享连接 ID、auto 或 web。
Pasa（pa）、影子（shadow）和 Worker 的头像按主题和猫名查表，avatar 填等号后的完整 ID，保留下划线。
${avatarCatalog}
例如给审阅搭档换上躺躺的工程师头像，使用 {"op":"configure","target":"worker:reviewer","changes":{"avatar":"panda"}}。仅按用户明确提供的信息修改。除单独切换成员记忆整理外，使用 configure 前请先解决待应用配置。用 status 核实。扫码、密钥、安装插件、开放额外访问等请在本机完成，不收集凭据。`;

function targetOf(settings: Settings, target: string) {
  if (target === "pa") return { kind: "pa", values: settings.pa } as const;
  if (target === "shadow") return { kind: "shadow", values: { ...settings.shadow, runtime: settings.shadowRuntime } } as const;
  if (target === "defaults") return { kind: "defaults", values: { defaultWorker: settings.defaultWorker, notifyId: settings.notifyId } } as const;
  const worker = settings.workers.find(w => "worker:" + w.id === target);
  if (!worker) throw new TypeError("未找到角色");
  return { kind: "worker", values: worker } as const;
}

const titles: Record<string, [string, string]> = {
  runtime: ["运行时", "Runtime"], model: ["模型", "Model"], effort: ["推理强度", "Reasoning effort"],
  cwd: ["工作目录", "Workspace"], name: ["名称", "Name"], avatar: ["头像", "Avatar"],
  notifyId: ["主动通知", "Notifications"], defaultWorker: ["默认成员", "Default Worker"],
  reactive: ["核实", "Verification"], proactive: ["巡查", "Monitoring"], shareActivity: ["活动共享", "Activity sharing"],
  timeoutMs: ["超时", "Timeout"], intervalMs: ["巡查间隔", "Interval"], cooldownMs: ["冷却", "Cooldown"],
  dailyBudget: ["每日预算", "Daily budget"], memoryReview: ["记忆整理", "Memory review"],
};

export function settingText(key: string, value: unknown, en: boolean) {
  const label = titles[key]?.[en ? 1 : 0] ?? key;
  if (key === "avatar") {
    const lang = en ? "en" : "zh";
    for (const theme of themes) {
      const cat = cats[theme.keys.findIndex(id => id === value)];
      if (cat) return `${label} ${cat[lang]} · ${theme[lang]} [${value}]`;
    }
  }
  const text = value === undefined || value === "" ? (en ? "default" : "默认")
    : value === "inherit" && key === "runtime" ? (en ? "inherited" : "跟随上级")
    : typeof value === "boolean" ? (en ? (value ? "on" : "off") : (value ? "开" : "关"))
    : key.endsWith("Ms") ? value + " ms" : String(value);
  return label + " " + text;
}

// Use the same validation and atomic write as the console. Never activate an
// unrelated draft along with an edit made in chat.
export function configure(prefs: Preferences, action: Action, en: boolean, reload?: (revision: number) => void) {
  fields(action, ["target", "changes"]);
  const { target, changes } = action;
  if (typeof target !== "string" || !changes || typeof changes !== "object" || Array.isArray(changes)
      || !Object.keys(changes).length) throw new TypeError("请选择要修改的设置");
  const { settings, active, pending, error } = prefs.read();
  const patch = changes as Action;
  const reviewOnly = Object.keys(patch).length === 1 && "memoryReview" in patch;
  const member = active.workers.find(w => "worker:" + w.id === target);
  if (error || (pending && (!reviewOnly || !member || !settings.workers.some(w => w.id === member.id)))) {
    return en ? "Resolve the pending settings first. Nothing changed." : "有未应用或无效的配置，本次未修改。请先处理已有设置。";
  }
  const { kind, values } = targetOf(settings, target);
  fields(patch, scopes[kind]);
  if ("memoryReview" in patch && kind === "worker" && (values.webSearch || member?.webSearch)) {
    return en ? "Public web search Workers always skip memory review." : "公开联网查询员始终不参与记忆整理。";
  }
  const next: Record<string, unknown> = { ...values };
  if ("runtime" in patch && patch.runtime !== next.runtime) {
    delete next.model;
    delete next.effort;
    delete next.workspaceWrite;
  }
  if ("model" in patch && patch.model !== next.model) delete next.effort;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null && (key === "model" || key === "effort")) delete next[key];
    else if (value == null || typeof value === "object" || (key === "cwd" && typeof value !== "string")) throw new TypeError();
    else next[key] = value;
  }
  const draft: Record<string, unknown> = { ...settings };
  if (kind === "pa") draft.pa = next;
  if (kind === "defaults") Object.assign(draft, next);
  if (kind === "shadow") {
    const { runtime, ...shadow } = next;
    draft.shadow = shadow;
    draft.shadowRuntime = runtime;
  }
  if (kind === "worker") draft.workers = settings.workers.map(w => w.id === values.id ? next : w);
  const saved = prefs.save(draft);
  if (reviewOnly) {
    const { values: current } = targetOf(saved.active, target);
    if (!("memoryReview" in current) || current.memoryReview !== patch.memoryReview) throw new Error("Worker memory review update failed");
    return [en ? "Active" : "已生效", current.name, settingText("memoryReview", current.memoryReview, en)].join(" · ");
  }
  const confirmed: Record<string, unknown> = { ...targetOf(saved.settings, target).values };
  const actual = Object.keys(patch).map(key => settingText(key, confirmed[key], en));
  if (saved.pending) reload?.(saved.revision);
  const status = !saved.pending ? (en ? "Active" : "已生效")
    : reload ? (en ? "Saved. Reload scheduled for idle time" : "已保存，等待空闲时重载")
      : (en ? "Saved. Restart to apply" : "已保存，重启后生效");
  const role = kind === "worker" ? String(confirmed.name) : kind === "shadow" ? (en ? "Shadow" : "影子") : kind === "pa" ? "PA" : "";
  return [status, role, ...actual].filter(Boolean).join(" · ");
}
