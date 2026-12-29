# Pasa v0.3.0 · 用 Webhook 把外部事件交给主助手

[English](en/Release-Notes-0.3.0.md) · **简体中文** · [npm](https://www.npmjs.com/package/pasa-cli/v/0.3.0) · [GitHub Release](https://github.com/ucasYToo/pasa/releases/tag/v0.3.0)

GitHub Actions 运行失败时，主助手可以查看事件，必要时请只读 Worker 核对排障手册，再把下一步建议发到你指定的聊天。

## 试一次

1. 运行 `pasa --web`，告诉 PA「创建一个叫 CI 的 GitHub Actions Webhook，运行失败时帮我排查，只通知 Web」。也可以打开「任务中心 → Webhook → 新建」。
2. 在后台复制 URL 并一次性领取密钥。点「发送测试事件」，用模拟数据实际运行已保存的指令。在「最近事件」里按编号找到记录，展开 PA 轨迹。
3. 按 [Webhook 指南](Webhooks.md)在本机发送签名请求，或只为这条回调配置 HTTPS。GitHub 预设只接收已结束且失败的运行，不会自动下载构建日志。

## 其他用法

- 带密钥发一个空 POST 即可触发固定指令。开启动态输入后，可附带外部 `prompt` 或 `data`。调用方无法指定 Worker 或通知目标。
- 在对话里创建、查看、测试、编辑、暂停、启用、轮换密钥或删除 Webhook。密钥在后台领取，保存在本机 Webhook 库中，请保护实例及备份。
- HTTP `202` 只表示收到事件。持久化实例重启后会恢复未完成事件，继续按投递编号去重。通用客户端请带上 `Idempotency-Key`。实际结果以 PA 答复为准。

发布检查使用本机 HTTP、模拟 GitHub 投递和模拟 Agent。对外 HTTPS 入口和真实 IM 交付需要在自己的部署环境中单独核对。

## 升级

等运行中的任务结束，停止 Pasa 并备份实例目录。使用 Node.js 22.13+、npm 10+，运行 `npm install -g pasa-cli@0.3.0`。在原目录按原参数启动。升级不会自动开放公网端口或创建 Webhook。

历史版本 · [v0.2.0](Release-Notes-0.2.0.md) · [v0.1.1](Release-Notes-0.1.1.md) · [v0.1.0](Release-Notes-0.1.0.md)
