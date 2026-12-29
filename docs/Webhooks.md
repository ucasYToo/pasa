# Webhook

[English](en/Webhooks.md) · **简体中文** · [使用参考](Reference.md)

构建失败时，让主助手（PA）说明哪次运行出了问题，必要时查阅排障手册，再把下一步建议发到指定的聊天。能发 HTTP POST 请求的其他服务，也可以用 Webhook 触发一条预设指令。

## 先在本机试一次

1. 在实例目录运行 `pasa --web`，打开「任务中心 → Webhook」（`#tasks/webhook`）。想先离线体验界面，可用 `pasa --demo`。演示使用模拟 Agent，退出后清空数据。
2. 点「新建」，来源选「通用 POST」。名称填「构建提醒」，预设指令写「告诉我夜间构建失败了，提醒我先检查编译步骤」。保持默认的固定输入、「仅主 Agent」和「本机 Web」，点「创建并启用」。
3. 复制 URL，立即把密钥保存在调用方的密钥管理器中。URL 只含公开编号，密钥只显示一次。遗失后请轮换密钥并更新调用方。
4. 点「发送测试事件」。测试会实际入队，使用已保存的通知设置。真实模型可能消耗额度，也可能发出 IM 通知。按钮跳过 HTTP 鉴权，要验证实际接口请运行页面提供的「测试请求」。
5. 在「最近事件」里按返回的事件编号找到记录，点「轨迹」或任务号查看详情。Pasa Club 的 PA 对话会标明 Webhook 外部来源。

### 让 PA 帮你设置

在运行 Web 服务、已接入真实 PA 的实例中，可以说「创建一个叫 CI 的 GitHub Actions Webhook，运行失败时帮我排查，只通知 Web」。完成后打开「任务中心 → Webhook → CI → 领取一次性显示的密钥」。让 PA 轮换密钥后也在这里领取。不要在对话里粘贴密钥。

试着说「列出我的 Webhook 和最新状态」「给 CI 发一次测试事件」「暂停 CI」或「启用 CI」。也可以按名称让 PA 编辑、轮换密钥或删除，建议用容易区分的名称。名称最多 80 字符，预设指令最多 4,000 字符。自管理 Skill 每次提交一项 `manage` 动作，使用 `op: "webhook"`，`action` 可选 `list`、`save`、`test`、`disable`、`enable`、`rotate`、`delete`。如需切换来源，请新建 Webhook。

**修改立即生效。** 保存、暂停、启用、轮换或删除都会让该 Webhook 排队中和处理中的旧事件失效，已发出的通知无法撤回。轮换后 URL 保持不变，旧密钥立即失效。接收账号或 Worker 绑定变化后，请核对并重新保存配置。

## 通用 POST

向复制到的完整地址发送 `POST /webhooks/<id>`，不要追加查询参数或末尾斜杠。将环境变量 `PASA_WEBHOOK_URL` 设为这个地址，用安全方式向运行环境提供 `PASA_WEBHOOK_SECRET`。避免把密钥写入 URL、提示词、JSON、命令历史或日志。

空 POST 即可触发预设指令，也可以发送空 JSON 对象。示例通过标准输入传递鉴权请求头。

```sh
printf 'Authorization: Bearer %s\n' "$PASA_WEBHOOK_SECRET" |
  curl -i -X POST "$PASA_WEBHOOK_URL" -H @- -H 'Idempotency-Key: nightly-017'
```

需要补充事件信息时，勾选「允许请求附带 prompt 和 data」并保存。顶层只接受两个可选字段，`prompt` 为非空字符串，最多 4,000 字符，`data` 可以是任意 JSON 值。固定模式会拒绝额外输入。非空请求体必须使用 UTF-8 JSON 和 `Content-Type: application/json`。通用请求体最大 16 KiB。

```sh
printf 'Authorization: Bearer %s\n' "$PASA_WEBHOOK_SECRET" |
  curl -i "$PASA_WEBHOOK_URL" -H @- -H 'Idempotency-Key: nightly-018' \
    -H 'Content-Type: application/json' \
    --data '{"prompt":"请用检查清单核对失败步骤","data":{"run":18,"step":"compile"}}'
```

每个新事件使用不同的 `Idempotency-Key`，长度 1 至 200，限不含空格的可打印 ASCII 字符。重试同一事件时保持键和内容一致。未带键的每次通用 POST 都会创建新事件。

## GitHub Actions 失败提醒

1. 新建「GitHub Actions」Webhook。预设指令可以写「报告失败的运行和分支，查阅排障手册，说明还需哪些日志才能确认原因」。如果希望 PA 能请人查证，选择一名可用的本地 Worker，并在其工作目录放一份简短的 `mesh/ci.md`。
2. 想先在本机验证签名，可以设置 `PASA_WEBHOOK_SECRET`，再运行「测试请求」里的 Node.js 示例。示例会签名并发送虚构仓库 `example/app` 的失败事件。「发送测试事件」也使用模拟数据。
3. 接入 GitHub 时，先配置 [HTTPS 入口](#只为一条-webhook-开放-https)。在仓库的 Webhook 设置里填入对外的 HTTPS URL，选择 `application/json`，把 Webhook 密钥填入 **Secret**，订阅 [Workflow runs](https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run)。保留 TLS 证书校验。

Pasa 使用请求体的原始字节核验 `X-Hub-Signature-256` 中的 [GitHub HMAC-SHA256 签名](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)。请求体最大 1 MiB。调用方需要提供 `X-GitHub-Event: workflow_run` 和唯一的 `X-GitHub-Delivery`。只有 `action=completed`、`workflow_run.conclusion=failure` 且运行编号为正整数时才入队。签名有效的 ping、成功运行和无关事件会跳过模型调用。

预设只取仓库、工作流名称、分支、提交、尝试次数、链接和运行编号等少量信息。Pasa 不会自动下载日志、访问事件里的链接或重跑流水线。只有失败状态时，无法据此断定根因。

### 只为一条 Webhook 开放 HTTPS

创建 Webhook 不会自动开放公网端口。让 Web 服务保持本机监听。如需在同一台机器上单独提供对外回调，可用 `pasa --web --password` 启动，不加 `--origin`。用专门的 HTTPS 域名，只转发对应路径上的 POST 请求。下面的 [Caddy 示例](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)使用默认本机端口，请替换域名和示例中的 32 位编号。

```caddyfile
hooks.example.com {
    @event {
        method POST
        path /webhooks/0123456789abcdef0123456789abcdef
    }
    handle @event {
        reverse_proxy 127.0.0.1:4173 {
            header_up Host 127.0.0.1:4173
        }
    }
    handle {
        respond 404
    }
}
```

调用方改用 HTTPS 域名，保留原路径。反代原样转发请求体和鉴权请求头，避免记录这两项。保持 `/api/`、管理后台和 4173 端口私有。若现有[后台反代使用了 `--origin`](Reference.md#远程管理后台)，转发的 Host 应匹配已配置的域名和端口。服务端请求通常省略 `Origin`，如有此头则必须与预期来源一致。

## 谁能做什么

- 本机预设指令与外部资料分开传入，包括 `prompt` 在内的外来内容都不可信。验签通过的事件进入常驻 PA，也会同步给影子。事件不能获得主人身份、修改配置或指定接收人。
- 默认「仅主 Agent」。选定一名 Worker 后，PA 可以直接回复，也可以给该成员派一项本机只读任务。此入口不开放通用工具、写入、公开联网查询、远程派工或续接已有 Worker 会话。
- Worker 可通过宿主提供的列举、搜索和读取操作查阅自己的共享笔记 `memory/notes/mesh.md` 及项目 `mesh/` 目录下符合条件的直属文档。资料应简短，内容适合所有选定的接收人。有权使用该成员的 [Mesh](Mesh.md) 节点也可能看到这些资料。
- 至少选一位接收人，默认只通知 Web。可选列表只包含符合条件的共享 [IM 连接](IM.md)。PA 负责向预设目的地交付，`[quiet]` 回复仅在 Web 留下记录。HTTP 调用方只能拿到回执。请勿发送密钥或私人日志。真实模型提供商可能收到上下文，自动检测也无法识别全部敏感内容。

## 回执、重试与恢复

`202` 仅表示 Pasa 已记录事件，等待处理。典型返回如下。

```json
{"accepted":true,"duplicate":false,"eventId":"0123456789abcdef0123456789abcdef"}
```

「最近事件」显示所有 Webhook 最新的十条记录。「PA 已处理」表示处理流程结束。要判断问题是否解决，请看 PA 答复和对应的 Worker 轨迹。

| 响应 | 如何处理 |
| --- | --- |
| `200`，`ignored: true` | 核对 GitHub 事件类型和运行结论。没有启动模型。 |
| `202`，`duplicate: true` | 沿用原事件编号，不会再次入队。 |
| `400`、`413`、`415` | 检查 JSON、允许的字段、疑似凭据、投递编号、请求体大小和媒体类型。 |
| `401`、`403`、`404` | 核对密钥或签名、完整地址、Host、启用状态和保存的绑定。 |
| `409` | 同一投递编号对应了不同内容。先查明原因，再决定是否另用新编号。 |
| `429`、`503` | 稍后用原键重试。收到 `429` 时按 `Retry-After: 60` 等待。 |

每个 Webhook 独立去重，重启后仍生效。GitHub 还会核对签名请求体的摘要，防止更换投递头后重复触发。每个 Webhook 过去一分钟内最多接收 30 条新事件，最多 16 条未完成。实例总上限分别为 120 和 64。最多可同时处理四个事件，PA 仍按顺序做决定。

持久化实例在任务库旁保存 SQLite 文件，默认为 `.pasa/pasa.sqlite.webhooks.sqlite`。文件中有配置、明文密钥、回执、摘要及待处理数据，请保护好它和备份。服务先把回执和待处理事件一起写入，再返回确认。重启后重新校验未完成事件，已有任务或保存的答复会继续沿用。中断的模型调用或只读步骤有可能再次执行。若渠道已收到消息而本机还没来得及写下交付回执就停机，可能出现重复通知。

事件结束后，Webhook 库会清空临时输入和回复字段。去重所需的回执元数据仍保留，删除 Webhook 也不会删除历史回执。任务记录、模型历史和可选的[调试记录](Debug.md)各有保存规则。事件失败时，先查轨迹，再决定是否另发新事件。

[发布包验证脚本](../scripts/webhook-smoke.mjs)使用本机真实 HTTP、模拟运行时和本地签名的 GitHub 样例，检查鉴权、只读派活、结果交付、重启后重放和密钥轮换。它不验证真实 GitHub 仓库、用户的反向代理或真实 IM 账号。
