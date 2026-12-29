# Pasa 使用与开发参考

[返回首页](../README.zh-CN.md) · [v0.3.0](Release-Notes-0.3.0.md) · [English](en/Reference.md)

[离线安装](#离线安装) · [从源码运行](#从源码运行) · [更新](#通过-npm-更新-pasa) · [对话命令](#对话命令) · [Web 后台](#web-后台) · [Webhook](Webhooks.md) · [恢复](#状态与恢复) · [PA 协议](#pa-回复协议-v2) · [本地开发](#本地开发) · [插件](#编写插件)

## 离线安装

从 GitHub Releases 下载 [pasa-cli-0.3.0.tgz](https://github.com/ucasYToo/pasa/releases/download/v0.3.0/pasa-cli-0.3.0.tgz)。在安装包所在目录打开终端。包内包含运行依赖，下载后即可离线安装和试用。

```sh
prefix="$HOME/.local/pasa"
npm install --offline --ignore-scripts --global --prefix "$prefix" ./pasa-cli-0.3.0.tgz
export PATH="$prefix/bin:$PATH"
pasa --version
pasa --demo
```

打开终端打印的网址，在 **Pasa Club → Pasa → 对话** 发送 `/job 清点物品：苹果、橘子、葡萄`。模拟 Worker 负责清点，影子复核，最后由 PA 回复 **3 项**。按 Ctrl+C 停止并清空演示数据。上述 PATH 设置只对当前终端生效。新开终端后可使用 `"$HOME/.local/pasa/bin/pasa"`，或将它所在的目录加入 PATH。

## 运行原则

**人把事交给 PA，PA 对结果负责。** 日常沟通主要在 IM，Web 默认概览，用来观察、管理和手动干预。软件保证消息投递、持久化、恢复和可追溯。语气、工作方法、选择谁执行、何时值得提醒，优先交给 Prompt 与 Agent。PA 应能发现、执行并回验日常管理动作。

1. 普通对话和定时消息同时给 PA 和影子，两者各有一条 FIFO 和独立连续会话。收到副本不必立即启动推理。PA 零工具调用，忙时反馈排队状态。PA 回复也同步给影子。
2. PA 能直答就直答，需核实时先回复再咨询影子。影子接着已有准备工作给出依据和建议，PA 再回答或派工。明确任务可以直接派。等待期间可以继续聊天。
3. **只有 PA 可以发起 Worker 任务。** 对话、Web 委托按钮、`/job`、定时器、影子核实和 Worker 回报都是 PA 的输入。谁都不能替它生成派工决定。消息头说明来源、必要的任务身份和通知建议。每次 PA 真正开始一轮才填入最新任务号和下一个编号。若最新是 108，PA 可派 109、110。整批验证、原子入库后再开始下一轮。路由、幂等、因果和会话恢复由宿主维护。
4. 任务开始和结束都会让影子知道。Worker 回报和影子建议是两份有来源的输入，回到同一 PA 排队处理。只有 PA 对用户交付。执行结束不等于目标达成。每次委托有独立编号，续做可沿用原 Worker 会话。中断恢复与补送已有回报沿用原任务。
5. 定时任务和用户消息共用 PA，通知有按需、必须、静默。指定 Worker 写进 Prompt。普通回复跟随来信，定时任务可选多个接收人。PA 可在最终回复指定本次去向，宿主保存原账号和后续交付关联。只解析可信最终回复，正文给人，尾部动作交给宿主。开头的 `[quiet]` 只抑制当次用户通知，后台保留结果，合法动作照常执行。基础和自定义心跳唤醒影子，`[!important]` 交给 PA 决策。
6. 启动时索引记忆。用户拥有人格和约定，PA 决定事实和待办，影子维护共享记忆与独立笔记。每天按设定时间给 PA 送当班最后一条整理消息，附影子当班笔记。写入成功后两者换新会话，失败保留旧会话。Worker 不随之重置。启动、重启、新会话、每日换班分别提示，用户可通过启动 Prompt 覆盖问候偏好。

运行细节见 [消息流与回复协议](PA-Interaction.md)、[定时任务与心跳](Schedules.md)和[每日记忆与交班](Daily-Memory.md)。下文列出运行条件与限制。开发者另见 [AGENTS.md](../AGENTS.md)。

## 从源码运行

在仓库根目录运行 `npm ci` 和 `npm run web -- --demo`。首次安装构建依赖可能需要联网。想离线演示持久化与恢复，可用 `npm run web -- examples/local.json`。使用自然语言对话和配置时，选择已登录的真实运行时。安装后运行 `pasa --help zh` 查看中文启动说明。

使用 Node.js 22.13+ 和 npm 10+。Node 22 可能提示内置 SQLite 处于实验阶段。若本机已登录 DeepSeek Harness 桌面版、Claude Code 和 Codex，直接试用三运行时配置。

```sh
npm ci
npm run web -- examples/team.json
```

1. 打开终端显示的本机地址，首页是**运行概览**。进入“设置 → 消息渠道”，按需添加私聊。微信用手机扫码，其他渠道填写账号和凭据环境变量名。没有机器人时直接用 Web。
2. 点概览里的角色进入主会话、影子或成员编辑。在 **Pasa Club** 点 Pasa、影子或任一 Worker 的头像，分别选择[小猫和主题](Crew-Art.md)，保存后立即生效。点左侧加号创建成员，或进入“团队管理”选择模板。[三运行时模板](../examples/team.json)用 DeepSeek 担任 PA 和通用助手，Claude Code 负责编辑，Codex 负责代码分析和单独的[公开联网查询](Workers.md#公开联网查询)。新实例也可以在对话中直接说“带我创建 Worker”。
3. 点 PA、影子或 Worker 的头像，进入设置，分别选择[运行时、模型和推理强度](Runtimes.md#模型与推理强度)。保存后点击“重载并生效”。影子默认跟随 PA，也可以单独选择 Codex、DeepSeek Harness 或 Claude Code。在“影子 → 设置 → 巡查策略”调整异步核实、主动关注、状态共享和预算。只有在“关注与研究”中指定文件和关键词后，才会检查文件。
4. 在 **Pasa Club** 选中角色，进入“设置”直接写主 Agent、影子或 Worker 的工作方式。按需修改后保存对应页面，再点“重载并生效”。若有对话、任务或核实在进行，请等它们结束。设置保存在任务库路径旁的 `.settings.json`，示例模板保持不变。更改环境变量后需重启进程。
5. 通过 IM 或“Pasa Club → Pasa → 对话”发送“让文字编辑在后台把『清晨的风很凉快』改成一句短诗”。默认共用 PA、任务和记忆。回复、异步核实和任务交付跟随本次来信，PA 可以按要求改选接收人。开启某条连接的独立上下文后，它有自己的会话、任务和记忆，本机管理员仍能看到消息。

也可以直接对 PA 说“工作日上午九点让影子用轻松的语气汇总正在进行的任务”。随后说“改成九点半”或“先暂停”。在“任务中心 → 任务设置”查看生效结果。使用支持结构化回复的真实运行时即可，首次引导可以跳过。详见[指令和对话管理](M2.md#启动-prompt-与对话管理)。

也可以只选择一个真实运行时或离线回显。配置了 IM 后，`npm start` 启动 IM 接收服务，`npm run web` 同时提供本机后台。未配置 IM 时前者进入交互式 CLI。

| 想用的运行时 | Web 后台，可同时接入 IM | CLI 或已配置的 IM |
| --- | --- | --- |
| Codex app-server | `npm run web` | `npm start` |
| Claude Code | `npm run web -- examples/claude.json` | `npm start -- examples/claude.json` |
| DeepSeek Harness | `npm run web -- examples/deepseek.json` | `npm start -- examples/deepseek.json` |
| 离线分块回显 | `npm run web -- examples/local.json` | `npm start -- examples/local.json` |

Web 默认监听 `127.0.0.1:4173`，使用终端输出的地址。可用 `pasa --web --port 4175` 临时指定端口，或用 `--port 0` 分配空闲端口。换端口仍使用原数据。新实例请使用独立工作目录和数据库。也可在配置的 `plugins` 里增加 `{ "id": "channel-web", "config": { "port": 4175 } }`。同一份数据库同一时间只运行一个入口。需要从其他设备访问时，见[远程管理后台](#远程管理后台)。

**停止 Pasa**　`pasa --web` 在前台运行，使用时请保留终端窗口。要停止服务，可在原终端按 Ctrl+C，点击网页顶栏的电源按钮，或选择「设置 → 服务与账号 → 停止 Pasa」。未开启密码登录时，也可以在另一个终端运行 `pasa stop`，默认连接 4173。自定义端口请按实际端口运行，例如 `pasa stop --port 4175`。该实例的 IM 和定时任务会一起停止，运行中的任务可能中断。[登录自启动](Autostart.md)设置保持不变。

[运行时配置与实测](Runtimes.md)列出了三种本机登录方式。macOS 上会优先查找 DeepSeek Harness 桌面版内置的 `dsh`。通过桌面账号登录即可使用，若已有 `DEEPSEEK_API_KEY`，可显式配置 `provider: "deepseek-account"` 选择账号线路。三个真实运行时会将模型输入发给相应服务。离线回显适合检查任务、持久化和关注流程，使用 `/job` 直接派活。

## Mesh 注册中心

局域网和 Tailscale 直连无需中心。节点无法互访时，可在独立工作目录运行 `pasa hub`。它仅启动注册中心，默认监听 `127.0.0.1:43940`，使用原生 TLS over TCP。用 `--host` 指定监听地址，`--port 0` 自动选端口。在同一目录另开终端运行 `pasa hub code mesh.example.com:43940`，换成节点可达的主机名和实际端口。输出是可复用的高权限加入码，勿贴入 PA 对话。节点另用一次性邀请授权委托。详见[部署、单机三进程示例与凭据更换](Mesh.md#自建注册中心)。

## 远程管理后台

控制台使用一个管理员密码。登录后可以看所有对话、查记忆、改设置、派活和停止服务。这个密码只管理 Web 访问，IM 连接单独配置。当前监听地址和登录状态在「设置 → 网络」查看。

| 使用场景 | 启动命令 |
| --- | --- |
| 默认只在本机使用，免密 | `pasa --web` |
| 本机也需要登录 | `pasa --web --password` |
| 可信内网或 VPN | `pasa --web --host 0.0.0.0 --password` |
| 通过同机 HTTPS 代理从公网访问 | `pasa --web --origin https://pasa.example.com --password` |

使用 `--password` 时在终端隐藏输入至少 12 个字符的独立密码，别把密码直接写进命令。无人值守可将该开关替换为 `--password-file /path/to/password`，文件为单行 UTF-8 文本，最多 1024 字节，只允许服务账号读取。也可以由进程管理器注入 `PASA_WEB_PASSWORD`。任选一个来源。[登录自启动](Autostart.md)需要用密码文件。每次启动要带上相同参数。换密码后重启，原有登录会话立即失效。

**可信内网**　`0.0.0.0` 表示监听全部 IPv4 网卡。浏览器打开 `http://<云电脑内网IP>:4173`，替换实际 IP 和端口。防火墙只放行可信设备。HTTP 会明文传输密码和会话 Cookie，请勿直接将这个端口开放到公网。

**公网 HTTPS**　把域名指向代理，在代理上配置 TLS。将 `--origin` 设为浏览器实际访问的 HTTPS 地址，如有非默认端口也要写上，不带路径。Pasa 仍监听回环地址。代理转发整个站点，保留原始 `Host` 和浏览器的 `Origin`，允许 `/api/events` 流式返回。以下是同机部署的 [Caddy 配置示例](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)。

```caddyfile
pasa.example.com {
    reverse_proxy 127.0.0.1:4173
}
```

指定 `--origin` 后打开 HTTPS 域名访问，其他 Host 会被拒绝。Pasa 不负责签发证书。[会话 Cookie](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) 使用 HttpOnly 和 SameSite=Strict，HTTPS 代理模式额外启用 Secure。登录有效期 12 小时。先保存编辑内容，再用顶栏「退出登录」断开共享该登录会话的标签页，服务继续运行。停止受密码保护的实例请用控制台电源按钮或启动终端的 Ctrl+C。

## 通过 npm 更新 Pasa

`npm run pack:local` 生成可离线安装的本地包。macOS 和 Linux 的 npm 全局安装指定可信的 `PASA_UPDATE_REGISTRY` 后，可在**设置 → 服务与账号**切换更新方式。默认每天检查，影子评估变化，有价值时由 PA 询问。要持续自动安装，可对 PA 说“以后帮我自动安装 Pasa 稳定版”，或发送 `/update mode auto`。新版验证后在下次启动生效，当前对话和任务继续运行。

可从 GitHub Releases 下载安装包。自动更新需要另行配置可信更新源。源码运行时更新入口显示原因，开发目录保持不变。详见[安装、更新和恢复](Updates.md)。

## 对话命令

在 Web 或 CLI 输入以下内容，任务编号以实际回执为准。

```text
/remember 语言 简体中文
帮我在后台写一份适合小学生的潮汐讲解，附一个观察实验
用我偏好的语言说一句早安
/jobs
/show j1
/trace j1
```

| 命令 | 效果 |
| --- | --- |
| 直接输入文字、`/new` | 与 PA 连续对话，或切换到新会话 |
| `/job [--worker ID] [--key 键] 任务` | 请 PA 安排一项工作。PA 确认派发后才有编号 |
| `/jobs`、`/show j1` | 查看任务状态、原始目标和已保存结果 |
| `/cancel j1`、`/resume j1` | 取消任务，或明确续接中断任务 |
| `/update`、`/update check`、`/update install 版本号` | 查看 Pasa 版本与状态、检查更新、安装已检查的版本 |
| `/remember 名称 内容`、`/memory`、`/forget 名称` | 添加或更新、列出、删除快捷偏好 |
| `/trace`、`/trace j1`、`/trace 轨迹ID` | 回放最近一条轨迹，或查看指定任务、指定轨迹的时间线 |
| `/trace runtime codex`、`/trace session 会话ID` | 按运行时、会话筛选轨迹事件 |
| `/checks`、`/dismiss r1` | 查看异步核实，或取消尚未完成的核实 |
| `/watch release.md stable`、`/goals` | 关注指定文件的关键词变化、查看预算和状态 |
| `/check`、`/history g1` | 立即检查、查看研究判断与证据 |
| `/pause g1`、`/follow g1`、`/unwatch g1` | 暂停、恢复、撤销并删除该目标的研究记录 |
| `/activity` | 查看派发任务及已授权观察的外部会话 |
| `/help`、`/exit` | 查看帮助。仅 CLI 支持 `/exit` 中断工作并退出，管道输入结束时等待队列交付 |

## Web 后台

| 入口 | 常用操作 |
| --- | --- |
| 概览 `#overview` | 从协作空间进入主会话、影子或 Worker。查看进行中任务、消息排队、今日用量、七天趋势和近期结果。详见[统计口径](Execution-Trace.md#概览统计) |
| [Pasa Club](Workers.md) `#workers` | 顶部固定 PA 和影子，下方按 Worker 展开会话。成员名旁是默认运行时。会话先看 5 个，每次再展开 5 个。点本机成员头像进入设置。已配对的远端 Worker 也列在这里，每项新委托独立开会话 |
| Club → Pasa `#pa` | 在一个对话中查看 Web 和 IM，按来源、对方、关键词或失败状态筛选。进入[主会话轨迹](Execution-Trace.md)查看从消息到派工和回报的过程。可中断本轮或开始新会话。换会话取消待核实的请求，已派发的 Worker 继续执行 |
| Club → 影子 `#shadow-agent` | 只读对话显示同步消息、PA 咨询、心跳、任务开始与结果复核。点消息旁的轨迹看这一轮。动态、记忆和设置仍可单独打开 |
| Club → 记忆 | 查看角色目录，直接编辑本机 Markdown 文件，查看和恢复历史版本。Worker 的“当天笔记”可跳回每次执行的最后回复。各角色的系统知识和工作区 Skill 见[记忆与交班](Daily-Memory.md) |
| **设置 → 记忆整理** | 默认本机时间每天 03:00 交班。可对 PA 说“每天两点半整理记忆，优先保留未完成事项”。想现在就看成果，先保存偏好，再点「立即整理」。会调用真实模型、写入记忆，模拟运行时不可用 |
| 设置 → [调试模式](Debug.md) `#settings` | 默认关闭。打开后，PA、影子和 Worker 的运行轨迹可逐轮展开系统指令、实际输入和最终输出。开关随任务库保存，重启继续记录，滚动保留 7 天 |
| [Mesh](Mesh.md) `#mesh` | 默认关闭。单向授权，[咨询和任务委托](Mesh.md#三个独立的设置)各自选择禁止、直接允许、接收方 PA 自主判断或接收方主人审批。回复外发另选直接回复、PA 判断或主人审核（默认）。委托只开放选中的 Worker。默认长期有效，也可设[授权限制](Mesh.md#长期和临时授权)。兼容旧入口 `#pack`。 |
| Club → 搜索 `#club-search` | 查找消息、任务、结果和工具名。切换到 `#traces`，按日期、轨迹、会话、运行时或任务筛选历史技术事件 |
| [任务中心](Schedules.md) `#tasks` | 默认设置 PA 定时任务和影子心跳。在“运行记录”中筛选任务，点任务名跳到 Club 对应会话。已授权的本地观察记录只读 |
| 设置 `#settings` | 选择主 Agent、影子的运行时、模型、推理强度和工作目录，或沿用启动模板。用 `#channels` 配置私聊、`#goals` 管理[文件关注](Goals.md) |

在“设置 → 工作区与运行时”选择 PA 工作目录。目录列表来自运行 Pasa 的主机，可输入路径、逐层浏览或筛选当前目录。影子与 PA 共用目录，普通 Worker 默认使用 `<PA 目录>/workers/<成员 ID>`。在 [Pasa Club → 成员设置](Workers.md#工作目录) 可单独选择项目目录或恢复默认。只想在另一个仓库做一次任务时，点 Worker 新会话输入框旁的文件夹图标。选择器也能新建文件夹。续接会自动沿用该会话的原目录。

原有的 `#chat`、`#sessions`、`#shadow-session`、`#memory`、`#prompts` 等书签仍可用，打开后会定位到 Club 对应的成员与标签。

在控制台按 `⌘ K` 或 `Ctrl K` 快速查找设置、成员和任务。可以搜「微信」「开机自启动」，也可以用 `#12` 或 `j12` 精确定位任务。使用方向键与回车跳转，Esc 关闭。Club 支持筛选进行中的会话和未读结果。

在任务中心委托后会回到 PA 对话，看回执、追问和任务卡。提交失败时原内容会保留。概览的近期消息和轨迹可分别打开。点击中断提示会筛出对应记录，确认后再决定是否恢复。

在 macOS 或 Linux 的持久化实例中，打开[设置 → 本地观察](Hooks.md)，开启 Claude Code、Codex 或 DeepSeek Harness（DSH）。**每个运行时只需打开一次开关**，使用同一份运行时配置的所有工作目录都生效。Codex 需在 `/hooks` 中审核 Pasa 命令。切换 DSH 开关前请退出 DSH，切换后重新打开。

在 **Pasa Club → 本地会话** 选择运行时，即可查看不同仓库的只读对话和轨迹。新收到的用户输入、最终回复和步骤元数据在本机保留 7 天。Pasa 跳过自己托管的会话，不扫描历史。关闭后移除本实例的注册并隐藏记录。

影子心跳可使用在办任务快照，个性化巡查内容通过指令设置。任意脚本定时执行未开放。审批可由执行器插件提供。

「任务中心 → [Webhook](Webhooks.md)」可接收带密钥的 POST 请求或经签名的 GitHub Actions 失败事件。PA 可以直答，或把一项只读任务交给选定的 Worker。按事件编号可查看轨迹。仅开放一条 Webhook 路径时，参考[单路径反代示例](Webhooks.md#只为一条-webhook-开放-https)。

## 状态与恢复

默认配置位于 [examples/codex.json](../examples/codex.json)。Codex 插件复用一个 stdio app-server 进程，按线程与轮次分流。Codex 默认使用只读沙箱。可在 [Pasa Club → 本机 Worker → 设置](Workers.md#codex-工作区写入) 为显式选择 Codex 的普通成员单独开启 `workspaceWrite`，允许它写入工作区、运行测试。PA 主会话按工作目录恢复，前台消息依次处理，内置执行器最多并行处理 3 个独立会话，同一 Worker 会话内依次执行。

用自然语言委托即可。Web、IM、CLI 发送的 `/job --key tides 写一份潮汐讲解` 也是给 PA 的消息。PA 可派工、追问或直接答复。只有可信最终回复声明了任务，宿主才会校验、持久化并返回编号。离线示例里的 fake PA 会对 `/job` 作出确定的派工回复。关闭 `assistant.config.allowModelDispatch` 后，所有入口都停止新派工。

- 默认任务库为工作目录的 `.pasa/pasa.sqlite`。任务目标与结果、影子复核与 PA 回报、核实问题与答复、会话标识和交付路由均以本地明文保存。Web 与 IM 合并后的对话列表只在服务内存保留最近 300 条，影子对话在内存另保留最近 300 个处理轮次。同一任务库和主账号下重载设置会保留这些列表。退出进程后内存清空，影子页仍可查看历史观察的时间与状态。开启调试后，调试正文也以明文保存在本机，关闭后停止新增，已有记录按原期限清理。模型服务另有自己的历史留存机制。
- PA 启动时索引共享记忆和快捷偏好，读入影子交班摘要和当班记录。支持续接时日常对话只在记忆变更后重新注入。消息头携带最近任务编号与下一个可用编号。普通 Worker 按成员 ID 使用[自己的入口文件和记忆](Workers.md#worker-的启动文件)，公开联网查询员不注入记忆。Shadow 可用笔记定位已有报告。默认在 `.pasa/agents/pa/` 和 `.pasa/agents/shadow/` 查看启动指令、`SOUL.md` 和 `memory/`。可用编辑器直接修改。打开 `CLAUDE.md` 或 `AGENTS.md` 查看角色分工、消息格式和可解析的回复示例。启动加载核心记忆，专题按需检索，原始资料按路径查阅。快捷偏好在 `pa/preferences.json`。详见[记忆与接口](M2.md#记忆与本机接口)。
- [手动整理和每日交班](Daily-Memory.md)都会更新核心记忆、专题和原始归档。手动整理只处理本班截至此刻的内容，保留当前会话和影子当天笔记。到点仍会合并后续进展，成功后 PA 和影子才换班。
- 在 **Pasa Club → 普通 Worker → 设置** 可单独开关记忆整理，也可让 PA 代改。默认开启，影子按成员汇总本班各会话中成功任务的最终回复。关闭后保留现有记忆，任务和当天笔记照常。公开联网查询员始终跳过整理。
- v2 的幂等范围是原请求。不同消息可以重复提出相同的需求。手动指定的 `/job --key` 和旧版 v1 键在库内全局去重，同键冲突会报错。
- 重启后 `queued` 自动继续，`running` 转为 `interrupted`。核对任务后输入 `/resume j1`。如有持久会话，执行器恢复原线程并发起续接轮次。缺少持久会话时，明确恢复会从原目标重新开始。内置多成员执行器将运行时断开限制到受影响的任务，其他会话可继续。
- 任务终态与交付回执分别持久化。交付指写入终端、当前 Web 消息队列或平台发送成功，未追踪用户已读。进程若在输出与确认之间退出，重启可能再显示一次已保存的结果。补送只读取结果，任务不会重跑。
- 运行轨迹保存结构化元数据，支持订阅和游标回放。详见[轨迹字段、统计与采集边界](Execution-Trace.md)。
- [本地会话观察](Local-Task-Collection.md) 以同一次采集驱动开发者轨迹、活动视图和 Shadow 唤醒。默认不采集。单独设置 assistant 的 `config.shareActivity: true` 才向 PA 和影子观察附加已授权外部会话的运行时、状态和更新时间。

## PA 回复

### PA 回复协议 v1

普通聊天只返回正文。Codex 适配器只信任同线程、同轮次、阶段为 `final_answer` 的最终助手消息。PA 可以在正文末尾追加一段机器控制块。

```text
收到，我会把讲解和实验分开处理。
<<<PASA_ACTIONS_V1>>>
{"jobs":[{"key":"tide-explanation","goal":"解释潮汐成因"},{"key":"tide-demo","goal":"设计潮汐观察实验"}]}
<<<END_PASA_ACTIONS>>>
```

宿主缓冲到成功终态，再解析独占一行的尾部标记。支持原生结构化输出的适配器可以在可信终态提供 `structuredReply`，结构为 `{ version: 1, text, jobs }`，纯对话可用空数组。普通流式片段、代码示例、引用、工具和 Worker 输出均无派发权限。

单批最多 8 项，每项只接受 `key` 与 `goal`。模型使用独立的 `pa:` 键前缀，重放相同请求须沿用键和目标。所有任务通过同一执行器，权限和工作目录由宿主配置。整批通过校验后以一次 SQLite 事务入队。主会话返回正文和实际编号，校验或提交失败时显示失败提示。中断时丢弃尚未完成的控制块。详见 [解析器](../packages/core/src/reply.ts) 和 [交互测试](../test/assistant.test.mjs)。

### PA 回复协议 v2

[Mesh 外部来访](Mesh.md#每次启动的权限)使用更小的操作范围。需要派工时只提交一项，明确指定 `workerId` 和 `permission`，保持原始 `goal`。不续接、不指定新收件人、不管理本机。下方续接示例适用于普通本机请求。

当前 PA 默认使用 v2，兼容上面的 v1。假设最新任务编号为 108，PA 决定让原成员接着第 105 号任务工作。

```text
我让之前那位同事接着核对，查完告诉你。
<<<PASA_ACTIONS_V2>>>
{"jobs":[{"id":109,"continueFrom":105,"goal":"核对新补充的两行数据"}]}
<<<END_PASA_ACTIONS>>>
```

`id` 必须从本轮给出的下一个编号连续递增。新工作可填 `workerId`，续做填 `continueFrom`，仅当有可靠估计时填 `etaMinutes`。`<<<PASA_ACTIONS_V2>>>` 支持互斥的 `jobs`、`shadow` 和 [`manage`](M2.md#启动-prompt-与对话管理) 动作，可附带 `suggestedReplies`。Web 点选建议只填入可编辑草稿，CLI 和 IM 展示文字。普通回复无需机器字段。

顶层 `recipients` 可指定本次回复和后续交付的多个接收人。`manage.recipients` 设置持久化的定时规则。两者都使用宿主在本轮提供的连接 ID。详见[最终回复送给谁](PA-Interaction.md#最终回复送给谁)。

默认每条普通消息同步触发影子观察，在线运行时在任务开始时也会通知影子。每项后台结果各调用一次影子复核和 PA 整理，可能增加模型用量。可在“Pasa Club → 影子 → 设置 → 巡查策略”关闭并行观察与复核，仍保留消息同步和 PA 收尾。

已有报告后试试“让 Shadow 核实 j1 报告里的数字，先回执”。收到 `r1` 就可以继续提问。Shadow 从已完成任务及显式记忆中找证据，结果回到同一 PA 会话排队。PA 结合新消息回答或继续派工，并附上来源。详见[协议、状态与限制](PA-Interaction.md)及[M2 实测记录](M2.md)。

## 本地开发

仓库根目录提供 `.nvmrc`。测试使用临时 SQLite、fake runtime 和模拟 stdio 服务，支持离线运行。

```sh
npm run build
npm test
npm run check:release
npm run demo
npm run demo -- examples/stream.json "Hello, Pasa."
```

两个 demo 分别输出 `echo: Hello, Pasa.` 和 `stream: HELLO, PASA.`。也可用 `npm run demo -- examples/echo.json "你好"` 指定配置和输入。demo 和测试会自行构建 workspace。

| 包 | 职责 |
| --- | --- |
| `@pasa/types` | 插件、配置解析器、服务键和版本化事件契约，以及运行时和渠道类型 |
| `@pasa/kernel` | 加载 JSON、校验配置和依赖、启动与卸载、注册服务、分发事件 |
| `@pasa/core` | 会话和 PA 插件，负责上下文、排队、恢复、交付和轨迹关联 |
| `@pasa/runtime-codex` | 通过 app-server 打开、恢复和中断线程，规范化流式事件 |
| `@pasa/store-sqlite` | 提供文件式记忆及任务、会话、异步核实与轨迹存储 |
| `@pasa/executor-local`、`@pasa/executor-workers` | 单执行器契约和[命名 Worker](Workers.md)，基于独立会话保存续接点 |
| `@pasa/pack` | [跨节点协作](Mesh.md)的设备发现、配对、授权、直连或注册中心桥接、指定 Worker 委托、任务关联与结果回传 |
| `@pasa/runtime-fake-echo`、`@pasa/runtime-fake-stream` | 两个可替换的运行时插件。后者还支持分块、中断和进程内恢复句柄 |
| `@pasa/runtime-claude`、`@pasa/runtime-deepseek` | 分别适配 Claude Code 和 DeepSeek Harness，共用 `runtime-process` 管理子进程 |
| `@pasa/channel-web`、`@pasa/channels-im` | 本机控制台、单人私聊渠道 |
| `@pasa/channel-webhook` | Webhook 鉴权、事件存储、去重与恢复 |
| `@pasa/observer-hooks`、`@pasa/shadow-goals` | 授权的本地事件采集和持续文件关注 |
| `@pasa/cli` | 组装插件目录，提供交互和单轮 demo 入口 |
| `@pasa/testkit` | 可复用的运行时契约测试 |

## 配置和版本

配置使用 JSON，顶层包含 `schemaVersion: 1` 和 `plugins`。每个插件条目包含 `id`，也可指定 `enabled`、`optional` 和 `config`。默认启用且为必需插件。示例中的 Core 始终依赖 `pasa.runtime` 服务。切换配置文件即可选择同一服务的不同实现。

插件清单的 `version` 和 `provides` 声明具体 SemVer 版本。当前 Kernel 插件 API 版本为 `1.0.0`，插件通过 `apiVersion` 声明兼容范围。消费者分别在 `requires.plugins` 和 `requires.services` 中声明插件或服务的版本范围。一个配置中，每个服务 ID 只允许一个启用的提供方。

启动前校验配置、提供方、版本和依赖环，并解析所有启用插件的配置。禁用的条目可以指向未注册的插件。可选插件在 setup 失败且资源清理成功时进入启动报告的 `skippedPlugins`。可选依赖方随之跳过，必需依赖方失败会触发整组回滚。配置或依赖图错误总会拒绝启动。

## 编写插件

跟随[插件开发与使用教程](Plugins.md)，或运行 `npm run build --silent && node examples/plugins/run.mjs`。示例把两个插件接到一起，统计轮次并验证释放顺序，无需真实账号。

内置和外部插件都通过 `definePlugin` 定义，由宿主加入 `Kernel` 的插件目录，再由配置启用。可选的 `schema.parse` 将原始配置解析为 setup 的类型化参数。解析应只做校验和转换。插件在 setup 中获取资源后，立即用 `onDispose` 登记释放操作。

```ts
import { definePlugin } from "@pasa/types";
import { sessionEvent, sessionServiceKey } from "@pasa/core";

export const observer = definePlugin({
  manifest: {
    id: "local-observer",
    version: "1.0.0",
    apiVersion: "^1.0.0",
    requires: { services: { [sessionServiceKey]: "^1.0.0" } },
  },
  setup(ctx) {
    ctx.on(sessionEvent, ({ turnId, event }) => {
      if (event.type === "completed") console.log(turnId);
    });
  },
});
```

- `provide` 只在 setup 期间开放，所有声明的服务都必须注册。插件凭声明的服务依赖调用 `get`，也可以读取自己已注册的服务。
- `defineEvent` 由契约包统一定义事件名、结构版本和 payload 类型。`emit` 按订阅顺序等待处理器，聚合处理错误。`on` 返回可重复调用的取消订阅函数。
- `Kernel.stop()` 逆序卸载整组插件。每个插件先移除订阅，再按登记的逆序释放资源，最后注销服务。资源释放时仍可读取存活的上游服务。已进入的事件处理器由插件自行收尾。停止后可重新启动并选择另一套配置。
- `testRuntimeProvider(name, start)` 可注册同一套运行时契约测试。它检查能力发现、文本与终态、取消隔离，以及适配器声明的中断和恢复能力。适配器通过 `AbortSignal` 处理轮次取消，`close` 可重复调用。支持跨进程恢复的适配器声明 `resumeScope`。
- 需要自定义审批时，用插件提供 `jobExecutorKey` 对应的 `JobExecutor`，在 `execute` 中实现用户自己的审批策略。在 CLI 目录中注册后，配置启用该插件并移除内置执行器，PA 继续使用同一服务。

## 技术取舍

- npm workspaces 和 TypeScript 项目引用提供真实的包边界、声明文件和依赖构建顺序。Node 内置测试器同时运行 Kernel 集成测试和 runtime 契约测试。
- Kernel 自行维护插件作用域和事件订阅，使用 `semver` 处理范围语义。静态插件目录与 JSON 配置让启动顺序和启用来源可检查。进程内插件以宿主权限运行，服务声明约束的是契约级访问。
- 内置 `node:sqlite` 以唯一键和带状态条件的更新保证任务领取、去重和交付回执的一致性。恢复所需的数据与运行轨迹使用不同的表。
- 三个真实运行时和两个 fake 实现同一个 `RuntimeProvider`。`ChannelAdapter` 为飞书、Lark、微信和 Telegram 提供按实例区分的会话地址、外部身份和消息接口。
- Pasa 采用 [MIT 许可](../LICENSE)，随包依赖见[第三方声明](../THIRD-PARTY-NOTICES.txt)。
