# Pasa

[English guide](https://github.com/ucasYToo/pasa#readme) · [中文指南](https://github.com/ucasYToo/pasa/blob/main/README.zh-CN.md)

Keep chatting while your primary agent delegates work, Shadow checks progress and the result comes back to you. Follow the handoff in Pasa Club. The local console supports English and Chinese.

## Quick start

Use Node.js 22.13+ and npm 10+ on macOS or Linux.

```sh
npm install --global pasa-cli
pasa --demo
```

Open the local URL and send `/job Count items: tea, juice, water` in Pasa Club → Pasa → Chat. The demo runs in memory with simulated agents. Stop it with Ctrl+C.

For a persistent instance, sign in to Codex on this machine, then run the following in a dedicated working directory.

```sh
mkdir -p "$HOME/pasa-home"
cd "$HOME/pasa-home"
pasa --web
```

Use **Set up in chat** to add a Worker. Real agents may send context to your model provider and use your account quota. Keep the console private. See [setup](https://github.com/ucasYToo/pasa/blob/main/docs/en/Setup.md) and [messaging](https://github.com/ucasYToo/pasa/blob/main/docs/en/IM.md).

## 中文快速开始

安装后用 `pasa --demo` 离线体验，在 Pasa Club 里给 Pasa 发送 `/job 清点物品：苹果、橘子、葡萄`。可在顶栏切换中文。按 Ctrl+C 退出，演示数据会清空。

在本机登录 Codex，进入单独的工作目录运行 `pasa --web`，从概览的「聊聊设置」创建第一位 Worker。真实运行时会消耗模型额度，可能向供应方发送上下文。请勿公开控制台。详见[初次设置](https://github.com/ucasYToo/pasa/blob/main/docs/Setup.md)。

MIT · [Third-party notices](https://github.com/ucasYToo/pasa/blob/main/THIRD-PARTY-NOTICES.txt)
