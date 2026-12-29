# Pasa · Personal Agent + Super Agent

[English guide](https://github.com/ucasYToo/pasa#readme) · [中文指南](https://github.com/ucasYToo/pasa/blob/main/README.zh-CN.md) · [GitHub Releases](https://github.com/ucasYToo/pasa/releases)

**Hand off a task and keep chatting.** Pasa coordinates Codex, Claude Code and DeepSeek Harness on your machine. A Worker runs the job in the background, Shadow reviews it and your primary agent brings the result back to the same chat. Open Pasa Club to follow the execution trace.

## Try it without a model account

Use Node.js 22.13+ and npm 10+ on macOS or Linux.

```sh
npx --yes pasa-cli --demo
```

Open the printed URL, select **Try a task** and press **Enter**. The simulated agents count three items and show you the handoff. **Ctrl+C** stops the demo and discards its data.

## Run with Codex

Sign in to Codex on this machine. Start in a dedicated directory to keep jobs, settings and Markdown memory between runs.

```sh
npm install --global pasa-cli
mkdir -p "$HOME/pasa-home"
cd "$HOME/pasa-home"
pasa --web
```

Choose **Set up in chat → Preview setup → Add Reviewer → Try a first task**. Send each draft with **Enter**. The reviewer should catch the ticket total of 25 and PA should report **20**. Keep the terminal open while Pasa runs. Stop it with **Ctrl+C** or `pasa stop` on the default port.

Real agents send context to the model provider and use account quota. Keep the admin console private. [Setup in chat](https://github.com/ucasYToo/pasa/blob/main/docs/en/Setup.md) · [Runtimes](https://github.com/ucasYToo/pasa/blob/main/docs/en/Runtimes.md) · [WeChat, Telegram, Feishu and Lark](https://github.com/ucasYToo/pasa/blob/main/docs/en/IM.md)

Use [Webhooks](https://github.com/ucasYToo/pasa/blob/main/docs/en/Webhooks.md) to send failed GitHub Actions runs or authenticated POST requests to PA. Choose notification recipients and optionally allow a read-only Worker to check your troubleshooting guide.

On a trusted private network, use `pasa --web --host 0.0.0.0 --password` and enter a password when prompted. For internet access, [use an HTTPS reverse proxy](https://github.com/ucasYToo/pasa/blob/main/docs/en/Reference.md#remote-console).

## 中文快速开始

在 macOS 或 Linux 上准备 Node.js 22.13+ 和 npm 10+，运行 `npx --yes pasa-cli --demo`。打开终端显示的网址，点顶栏的 **中文**，在概览点 **试着派活**，按 **Enter** 发送。模拟 Worker 清点物品，影子复核，主助手回报 **3 项**。演示无需登录，按 **Ctrl+C** 退出后清空。

要用真实模型，先在本机登录 Codex，按上面的安装命令在单独目录启动 `pasa --web`。依次点「聊聊设置 → 看看推荐配置 → 添加审阅搭档 → 试派第一个任务」，每次按 **Enter** 发出草稿，看看主助手能否把示例中的 25 张票纠正为 **20 张**。真实调用会向模型服务商发送上下文并消耗账号额度。在可信内网可用 `pasa --web --host 0.0.0.0 --password` 启动，公网访问请[配置 HTTPS 反向代理](https://github.com/ucasYToo/pasa/blob/main/docs/Reference.md#远程管理后台)。

在「任务中心 → [Webhook](https://github.com/ucasYToo/pasa/blob/main/docs/Webhooks.md)」把 GitHub Actions 失败事件或带密钥的 POST 请求交给 PA。可指定通知接收人，并允许一名 Worker 只读查阅排障手册。

[对话设置](https://github.com/ucasYToo/pasa/blob/main/docs/Setup.md) · [切换运行时](https://github.com/ucasYToo/pasa/blob/main/docs/Runtimes.md) · [连接 IM](https://github.com/ucasYToo/pasa/blob/main/docs/IM.md)

[MIT](https://github.com/ucasYToo/pasa/blob/main/LICENSE) · [Third-party notices](https://github.com/ucasYToo/pasa/blob/main/THIRD-PARTY-NOTICES.txt)
