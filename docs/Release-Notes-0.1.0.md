# Pasa v0.1.0 版本说明

**简体中文** · [English](en/Release-Notes-0.1.0.md)

把一件事交给主助手（PA），它派给 Worker，等影子复核后把结果带回原对话。等待期间可以继续聊。在 Pasa Club 里能沿着同一件事查看谁接了任务、做了什么、最后如何交付。

[GitHub Release](https://github.com/ucasYToo/pasa/releases/tag/v0.1.0) · [MIT 许可](../LICENSE) · [第三方声明](../THIRD-PARTY-NOTICES.txt)

## 先离线试用，约 3 至 5 分钟

从 GitHub Releases 下载 [pasa-cli-0.1.0.tgz](https://github.com/ucasYToo/pasa/releases/download/v0.1.0/pasa-cli-0.1.0.tgz)。准备 macOS 或 Linux、Node.js 22.13+ 和 npm 10+。在下载目录执行以下命令，离线安装到独立试用目录。

```sh
trial="$(mktemp -d "$HOME/pasa-trial.XXXXXX")"
npm install --offline --ignore-scripts --global --prefix "$trial/npm" ./pasa-cli-0.1.0.tgz
cli="$trial/npm/bin/pasa"
"$cli" --version
"$cli" --demo
```

1. 确认版本是 `0.1.0`，打开终端打印的本机地址。界面默认英文，点顶栏 **中文** 切换。
2. 进入 **Pasa Club → Pasa → 对话**，发送 `/job 清点物品：苹果、橘子、葡萄`。预期由 PA 回复清点结果 **3 项**。从任务卡打开 Worker 会话和轨迹。
3. 在终端按 Ctrl+C 停止。演示使用模拟运行时，无需登录，退出后清空演示数据。自然语言配置和记忆整理需要真实运行时。

## 用真实 Codex 完成第一项任务

先在本机登录 Codex。真实调用会使用账号额度。沿用同一终端，另建一个空目录作为持久化实例。

```sh
mkdir "$trial/instance"
cd "$trial/instance"
"$cli" --web --port 0
```

打开新地址，从概览进入 **聊聊设置**。依次选择 **看看推荐配置**、**添加审阅搭档**、**试派第一个任务**。每次先检查草稿，再按 Enter 发送。试派前应没有任务，发送后应只有一项。查看 PA 派工、Worker 执行和影子复核的记录，确认 PA 把公告里的合计从 25 改为 **20**。

说“结束引导”，按 Ctrl+C 停服。在原目录再次运行 `"$cli" --web --port 0`，用终端新打印的地址检查成员和结果仍在，引导不再重复。端口 `0` 自动选择空闲端口，试用时不支持登录自启动。[对话配置](Setup.md)

## 还可以试什么

- 在[任务中心](Schedules.md)设置提醒和影子心跳。在[记忆整理](Daily-Memory.md)中设置时间与偏好，或立即整理。手动整理保留当前会话和当天笔记。
- 在 Pasa Club 查看各成员的 Markdown 记忆和轨迹。可选的[本地观察](Hooks.md)按运行时开启，覆盖同一配置下的多个工作目录。观察只读，默认关闭。
- 控制台默认只监听本机回环地址，请勿公开。真实运行时可能将任务和上下文发送给模型服务。仅连接可信私聊。[调试模式](Debug.md)默认关闭，开启后会在本机保留最近七天的完整轮次输入输出。

## 验证范围与反馈

Codex、Claude Code 和 DeepSeek Harness 的模型、续接和轨迹能力各有差异。微信、Telegram、飞书和 Lark 使用模拟平台测试。真实账号收发、不同系统的登录自启动及在线更新仍需单独验证。详见[运行时](Runtimes.md)、[消息渠道](IM.md)与[发布自检](Release.md)。

从源码构建时，在仓库根目录运行 `npm ci` 和 `npm run pack:local`，安装包位于 `.pasa/releases`。首次安装构建依赖可能需要联网。运行 `npm test` 和 `npm run check:release` 验收。

反馈问题时请附版本、系统、运行时、复现步骤、预期与实际结果。请先删去个人路径、凭据和私聊内容，不要上传完整调试记录。
