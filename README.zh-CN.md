# Pasa · Personal Agent + Super Agent

[English](README.md) · **简体中文** · [npm](https://www.npmjs.com/package/pasa-cli) · [v0.3.0](docs/Release-Notes-0.3.0.md) · [文档](docs/Reference.md) · [MIT](LICENSE)

**把活交给 Pasa，接着聊别的。结果出来了，它会回到原来的对话里告诉你。**

Pasa 在你的 Mac 或 Linux 主机上调度 **Codex、Claude Code 和 DeepSeek Harness**。出门前在微信里说一句「帮我看看刚改的代码有没有漏测」，Pasa 就会安排审阅，把结果发回微信。想看它怎么查的，打开 Pasa Club 就能追到每一步。

## 不用登录模型账号，先试一次

准备 Node.js 22.13+ 和 npm 10+，运行下面这条命令就能体验，无需全局安装。

```sh
npx --yes pasa-cli --demo
```

打开终端打印的网址，点顶栏的 **中文** 切换语言。在概览点 **试着派活**，按 **Enter** 发出示例。演示使用模拟 Agent，下载完成后可离线使用。按 **Ctrl+C** 退出并清空演示数据。

![Pasa 运行概览，主助手、影子和 Worker 刚完成一次模拟任务](assets/readme/overview-zh.png)

<details>
<summary><strong>展开看 Pasa Club 里的派活和交付</strong></summary>

示例发送的是 `/job 清点物品：苹果、橘子、葡萄`。主助手（PA）派活，Worker 清点，影子复核，最后由 PA 告诉你清单里有 **3 项**。点任务卡可以看 Worker 的会话，点回复旁的「轨迹」可以看 PA 如何处理这次请求。

![Pasa Club 里的用户请求、任务卡和主助手的最终答复](assets/readme/club-zh.png)

</details>

## 用真实的 Codex 完成第一个任务

先在这台机器上登录 Codex。选一个单独的目录启动 Pasa，以后从同一目录启动就能沿用设置、任务和记忆。真实调用会把上下文发给模型服务商，并消耗账号额度。

```sh
npm install --global pasa-cli
mkdir -p "$HOME/pasa-home"
cd "$HOME/pasa-home"
pasa --web
```

1. 从概览进入 **聊聊设置**，依次点 **看看推荐配置**、**添加审阅搭档**。按钮会填入草稿，每次按 **Enter** 发送。
2. 点 **试派第一个任务**，发出示例公告「周一卖了 12 张票，周二卖了 8 张，一共卖了 25 张。」
3. 拿到任务编号就能接着聊。等 PA 回来，看它有没有把总数纠正为 **20 张**。点任务卡可以核对审阅搭档的工作。

`pasa --web` 在前台运行，使用期间请保留终端，也可以开启[登录自启动](docs/Autostart.md)。按 **Ctrl+C** 或在另一个终端执行 `pasa stop` 可停止默认端口上的实例。下次在同一目录运行 `pasa --web` 即可。

**在云电脑上运行**　后台默认只在本机监听。在可信内网使用 `pasa --web --host 0.0.0.0 --password`，按提示输入密码。公网访问请保持后台端口私有，按[远程管理后台](docs/Reference.md#远程管理后台)配置 HTTPS 反向代理。

## 接下来可以试什么

| 你可以这样说或做 | 去哪里看结果 |
| --- | --- |
| 「帮我看看刚改的代码有没有漏测。」 | 先把审阅搭档的[工作目录](docs/Workers.md#工作目录)设为代码仓库。点它的头像可以选[运行时、模型和推理强度](docs/Runtimes.md)。 |
| 「工作日上午九点让影子汇总进行中的任务。」再说「改到九点半。」 | 去[任务中心](docs/Schedules.md)核对保存的规则和时间。 |
| 「GitHub Actions 失败时，告诉我先查哪里。」 | 在对话里或「任务中心 → Webhook」创建 [Webhook](docs/Webhooks.md)，把地址和密钥填到 GitHub。需要时可允许一名 Worker 只读查阅排障手册。 |
| 「给我加个编辑，帮我核实事实，保留我的语气。」 | 在 [Pasa Club](docs/Workers.md) 打开新成员，查看它的指令、会话和记忆。 |
| 「今晚整理记忆时，优先保留今天还没定下来的事。」 | 直接打开 [Markdown 文件](docs/Daily-Memory.md)，也可以在「设置 → 记忆整理」点「立即整理」。 |
| 照常在终端里直接使用编程助手。 | 为对应的运行时开启[本地观察](docs/Hooks.md)，就能在 Club 里只读查看不同仓库的新会话和轨迹。默认关闭。 |
| 「让开发机上的代码助手核对一下测试命令。」 | 在开发机把命令写入项目的 `mesh/testing.md`，通过 **Mesh** [分享代码助手](docs/Mesh.md#委托指定的-worker)。在 Pasa Club 选中它，或直接向自己的 PA 点名。答复回到原对话。 |

### 连接自己的设备，或为团队提供专业能力

在 [Mesh](docs/Mesh.md) 里，每个方向分别设置**咨询**、**任务委托**和**回复外发**。团队可以让产品同事向专家咨询，遇到需要改文件的工作，再按委托规则处理。来信先到接收方的主 PA，它可以直接答，也可以找获准的 Worker 核实。主人随后能问「今天谁找你咨询了？」

只读成员可以自行搜索对外笔记和项目的 `mesh/` 目录。[回复外发](docs/Mesh.md#哪些内容能发给对方)默认由主人逐条审核。自己的设备间可以选「直接回复」。即使接单时需要你批准，完成后也会直接发回允许分享的结果，无需二次审核。选「PA 判断」则由 PA 按你的规则决定是否发送。

想在 IM 里处理待办，可在 **Mesh → 本机设置 → 审批私聊** [绑定主人私聊](docs/Mesh.md#在-im-里审批)，用 `/mesh` 查看请求和拟发回复。

自己的设备一次配对可用到撤销。支持局域网、Tailscale 直连和[自建注册中心](docs/Mesh.md#自建注册中心)桥接，也可以[在一台电脑上试用三个节点](docs/Mesh.md#在一台电脑上试用三个节点)。

### 从手机和 Pasa 聊天

在「设置 → 消息渠道」[连接微信、Telegram、飞书或 Lark](docs/IM.md)。每条连接对应一个机器人和一位用户的文字私聊，同一平台也能连接多个机器人。微信和 Telegram 用轮询，飞书和 Lark 需要对外提供 HTTPS 消息回调。消息回调与管理后台分开配置。

默认情况下，各条连接共用 PA、任务和记忆，只接入愿意共享上下文的可信对话。开启[独立上下文](docs/Workspaces.md)后，该连接拥有自己的会话、任务和记忆。本机管理员仍能看到消息，Worker 仍可能共用工作目录。[渠道测试](docs/IM.md#验证范围)使用模拟平台，真实账号仍待联调。

## 运行原则

**只有 PA 可以派活，最后也由 PA 交付。** 能直接回答就直接答，需要核实就先问影子，明确的任务可以直接交给 Worker。普通对话和定时消息都会同步给影子，它会留意进度、复核结果。Worker 的原始回报和影子的建议分别回到同一个 PA 会话，由 PA 判断目标是否达成、要不要继续查、怎么回复你。

[运行轨迹](docs/Execution-Trace.md)把原始请求、派活、复核和交付串起来。进入 Worker 的轨迹可以看运行时实际提供的工具调用和执行细节。按需开启[调试模式](docs/Debug.md)后，本机会保留最近七天各轮的完整输入和输出。

## 状态与恢复

- Codex 沙箱默认只读。在运行 Worker 的机器上，可以单独[允许指定 Codex 成员写入工作区并运行测试](docs/Workers.md#codex-工作区写入)。Pasa 自己管理本地的设置、任务和记忆文件。
- 默认任务库是 `.pasa/pasa.sqlite`，任务内容和交付记录以明文保存在本机。后台最近 300 条聊天消息保存在内存中，退出进程后清空。
- 重启后，排队中的任务自动继续，原本正在运行的任务标为 `interrupted`。先用 `/show j1` 核查，再用 `/resume j1` 恢复，记得换成实际任务号。无法续接原会话时会从原目标重新执行。
- [恢复细节](docs/Reference.md#状态与恢复) · [离线安装](docs/Reference.md#离线安装) · [版本更新](docs/Updates.md)

## 编写插件

在源码目录执行 `npm ci`，再用 `npm run web -- --demo` 试跑。内置插件与第三方插件遵循同一份契约。[插件教程](docs/Plugins.md)用两个小插件演示如何统计轮次、按相反顺序退出。想增加一种界面语言，也可以直接[导入语言包](docs/Languages.md)，无需重新构建。

<details>
<summary>运行时插件如何把动作交给 Pasa</summary>

### PA 回复协议 v2

默认协议从 PA 可信的最终回复中读取派活、影子咨询或管理动作。普通对话只需正文。[查看续接任务的例子](docs/Reference.md#pa-回复协议-v2)。

### PA 回复协议 v1

旧版集成可提交一批带幂等键的任务目标。宿主校验整批任务后再入队。[查看 v1 格式](docs/Reference.md#pa-回复协议-v1)。

</details>

[对话配置](docs/Setup.md) · [命令速查](docs/Reference.md#对话命令) · [产品原则](docs/Product-Principles.md) · [路线图](docs/Roadmap.md) · [发布自检](docs/Release.md) · [第三方声明](THIRD-PARTY-NOTICES.txt)
