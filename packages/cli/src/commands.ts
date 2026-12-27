import { assistantKey, type AssistantReply } from "@pasa/core";
import type { Kernel } from "@pasa/kernel";
import { goalsKey } from "@pasa/shadow-goals";
import { activityViewKey, checkStoreKey, jobStoreKey, memoryStoreKey, traceStoreKey, type Job } from "@pasa/types";
import type { Updates } from "./updates.js";
import { replay } from "./trace.js";

const help = `直接输入消息与 PA 对话。/new 开始新对话。
/job [--worker 名称] [--key 键] 任务内容    请 PA 安排后台任务
/jobs                      列出任务
/mesh                      在 Web 或已绑定的主人私聊查看待审批项
/show 编号                 查看任务和结果
/trace [任务编号或轨迹 ID]  回放轨迹，默认显示最近一条
/trace runtime 名称         按运行时筛选
/trace session 会话ID       按会话筛选
/cancel 编号               取消任务
/resume 编号               恢复中断任务
/remember 名称 内容         保存或更新记忆
/memory                    列出记忆
/forget 名称               删除记忆
/watch 文件 关键词           开始关注一个工作区内文件
/goals 或 /history [编号]    查看关注或研究记录
/pause g1 或 /follow g1      停用或恢复关注
/unwatch g1                 撤销关注并删除研究记录
/check                      立即巡查关注目标
/checks 或 /dismiss r1       查看或取消异步核实
/activity                   查看授权观察的会话与任务
/update [check]             查看 Pasa 版本或检查更新
/update install 版本号      安装已检查的稳定版
/update mode off|notify|auto 手动检查、检查并提醒或自动安装
/exit                       退出并中断当前工作`;

function split(text: string): [string, string] {
  const index = text.search(/\s/);
  return index < 0 ? [text, ""] : [text.slice(0, index), text.slice(index).trimStart()];
}

export function summary(job: Job): string {
  return `[${job.id}] ${job.status}  ${job.goal}`;
}

export function format(reply: AssistantReply, draft = false): string {
  const receipts = draft ? [] : reply.jobs.map(job => "任务 " + job.id + (job.status === "queued" ? " 已排队" : " 已记录"));
  if (reply.checkId) receipts.push(`正在核实（${reply.checkId}）`);
  if (reply.dispatchError) receipts.push(reply.dispatchError);
  if (!draft) for (const item of reply.suggestedReplies ?? []) receipts.push(item.label + " · " + item.text);
  return [reply.text, ...receipts].filter(Boolean).join("\n");
}

export function command(kernel: Kernel, line: string, signal: AbortSignal, traceId?: string, updates?: Updates): string | Promise<string> {
  const assistant = kernel.get(assistantKey);
  const jobs = kernel.get(jobStoreKey);
  const memory = kernel.get(memoryStoreKey);
  const [name, args] = split(line);
  function goals() {
    if (!kernel.has(goalsKey)) throw new Error("请先在配置中启用 shadow-goals");
    return kernel.get(goalsKey);
  }
  switch (name) {
    case "/update":
      return updates?.command(args) ?? "此连接没有实例更新入口。";
    case "/watch": {
      const [file, keyword] = split(args);
      if (!keyword) throw new Error("用法 /watch 工作区内文件 关键词");
      const goal = goals().watch(file, keyword);
      return `[${goal.id}] ${goal.enabled ? "关注中" : "已暂停"} · ${goal.file} · ${goal.keyword}`;
    }
    case "/goals":
      return goals().list().map((g) => `[${g.id}] ${g.enabled ? "关注中" : "已暂停"} · ${g.file} · ${g.keyword} · 今日剩余 ${g.remainingToday} ${g.problem ?? ""}`).join("\n") || "暂无关注";
    case "/history":
      return goals().history(args || undefined).map((f) =>
        `[${f.goalId}/${f.id}] ${f.delivery} · ${f.summary} · ${f.reason} · ${f.evidence}`).join("\n") || "暂无研究记录";
    case "/pause":
      return "已暂停 " + goals().pause(args).id;
    case "/follow":
      return "已恢复 " + goals().resume(args).id;
    case "/unwatch":
      goals().revoke(args);
      return "已撤销 " + args;
    case "/check":
      return goals().check().then((results) => `新增 ${results.length} 条研究记录`);
    case "/checks":
      return kernel.get(checkStoreKey).list().map((r) => `[${r.id}] ${r.status} · ${r.question}`).join("\n") || "暂无核实";
    case "/dismiss":
      assistant.dismiss(args);
      return "已取消核实 " + args;
    case "/activity":
      if (!kernel.has(activityViewKey)) return jobs.list().map(summary).join("\n") || "暂无任务";
      return kernel.get(activityViewKey).list().map((a) => a.origin === "pasa"
        ? `[${a.jobId}] ${a.status}  ${a.summary}`
        : `[只读] ${a.runtime} ${a.sessionId} · ${a.status}`).join("\n") || "暂无活动";
    case "/help":
      return help;
    case "/jobs":
      return jobs.list().map(summary).join("\n") || "暂无任务";
    case "/trace":
      return replay(kernel.get(traceStoreKey), args);
    case "/show": {
      const job = jobs.get(args);
      if (!job) throw new Error(`找不到任务 ${args}`);
      return [summary(job), job.report?.text, job.output].filter(Boolean).join("\n");
    }
    case "/cancel":
      assistant.cancel(args);
      return "";
    case "/resume":
      assistant.resume(args);
      return `任务 ${args} 已重新排队。`;
    case "/remember": {
      const [key, value] = split(args);
      if (!value) throw new Error("用法 /remember 名称 内容");
      memory.set(key, value);
      return `已记住 ${key}`;
    }
    case "/memory":
      return memory.list().map(({ key, value }) => `${key} = ${value}`).join("\n") || "暂无记忆";
    case "/forget":
      return memory.forget(args) ? `已删除 ${args}` : "没有这条记忆";
    case "/new":
      assistant.newConversation();
      return "已开始新对话";
    default:
      if (name.startsWith("/") && name !== "/job") throw new Error("未知命令，输入 /help 查看用法");
      return (traceId ? assistant.receive({ kind: "user", sender: "本机", channel: "CLI" }, line, traceId, signal)
        : assistant.chat(line, signal)).then((reply) => {
        if (reply.dispatchError) throw new Error(`PA> ${reply.text}\n${reply.dispatchError}`);
        return reply.quiet ? "" : "PA> " + format(reply);
      });
  }
}
