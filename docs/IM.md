# 私聊与本机 Web

[English](en/IM.md) · **简体中文**

一个 Pasa 可以同时连接多个私聊，包括两个不同的微信机器人。**每条连接绑定一个机器人和一位用户**。当前只处理绑定用户的私聊文本，忽略群聊和附件。IM 推荐回复以可复制的文字显示，复制后自行发送。

| 渠道 | 接入方式 | 需要公网接收地址吗 |
| --- | --- | --- |
| 本机 Web | 浏览器连接本机服务 | 不需要 |
| 微信 | 本人扫码，Pasa 通过 iLink 长轮询 | 不需要 |
| Telegram | 专用机器人，Pasa 主动拉取 | 不需要 |
| 飞书、Lark | 每个应用单独推送到自己的回调端口 | 需要，只转发消息回调 |

这些设置只负责消息收发。模型联网和 Worker 会话续接取决于运行时。控制台只监听本机，勿将控制台暴露到公网。

## 配置入口

1. 在项目根目录启动 Web，例如已配置 Codex 时执行 `npm run web -- examples/codex.json`。打开终端显示的地址，进入 **设置 → 消息渠道**（`#channels`）。
2. 点平台添加一条连接。可填便于辨认的备注名，例如“小梨”。按需开启“独立上下文”。继续添加同一平台的私聊时，请使用另一个机器人。
3. 微信按下文扫码。其余平台只在凭据栏填写**环境变量名**，留空使用平台默认名称。不同机器人请分别配置各自的变量名和凭据。不要把密钥写入表单、聊天、配置文件或仓库。
4. 点击“保存设置”和“重载并生效”。如提示缺少变量，请在启动 Pasa 的环境中设置后重启。核对每条连接的状态，再从对应私聊发一条测试消息，确认回复对象。
5. 停用时移除该连接，保存并重载。需要撤销授权时还应在对应平台操作。飞书、Lark 请一并停用相应事件订阅和反向代理。

下面的 Telegram、飞书和 Lark 插件配置可放在本地启动模板的 `plugins` 数组中。模板里的首条 IM 连接（`primary`）与 Web 共享上下文，更换或移除其绑定会切换数据空间，暂停定时任务和心跳。想保留这条绑定时，请在 Web 新增连接。

## 微信

1. 在“添加微信”点“生成二维码”。用需要绑定的微信扫码并在手机上确认。如页面要求数字验证码，按手机提示在本机绑定窗口输入。
2. 扫码成功后保存并重载。建议先从微信给机器人发一条文字，再验证定时通知。第二条微信连接要重新添加、单独扫码，确认返回不同的机器人账号。
3. 遇到二维码过期可重新生成。绑定失效时编辑对应连接，点“重新扫码”并重载服务。已重新授权同一账号时也需重载。

插件依据[腾讯公开的微信 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)实现扫码和文本收发。按机器人和用户分别保存拉取游标、去重标记和回复上下文。即使连发多条消息，较晚完成的任务仍可使用原消息的上下文。主动通知尽量使用该连接最近收到的上下文，平台是否接受无上下文发送仍待实测。

扫码成功后，绑定凭据单独写入本机 `<设置文件>.wechat/` 目录。设置只引用机器人与用户标识。使用内存数据库时凭据只保留到进程退出。移除连接会停止监听，已写入的本机凭据文件会保留。请妥善保管这个目录与本地数据库。

## 共享或独立上下文

- **共享上下文（默认）**。各共享私聊与本机 Web 使用同一个 PA、影子、任务和记忆。后续对话可能引用其他共享连接的内容，适合愿意共用上下文的成员。
- **独立上下文**。该连接有自己的 PA、影子、任务库和记忆，回复仅回本连接，不接收共享定时任务与主动通知。共享实例的管理动作和本地观察流不会转给它。本机后台仍可查看其消息，运行时配置、Worker 和工作目录仍可能共用。需要文件权限隔离时应另行划分工作环境。

## 消息发给谁

| 场景 | 默认去向 |
| --- | --- |
| 用户私聊、Web 提问、异步核实和 Worker 回报 | 回到原对话，由 PA 交付 |
| 启动问候、主动提醒 | 使用“设置 → 消息渠道 → 主动通知发送到” |
| PA 定时任务 | 使用[规则的接收人](Schedules.md#选择接收人)，未指定时跟随主动通知设置 |

“自动”（`notifyId` 为 `auto`）会在仅有一条共享 IM 连接时选它，没有或有多条时只发本机 Web。也可以明确选择本机 Web 或某一条共享连接。使用 `/new` 开启新会话时，问候默认回到发起命令的对话。

可以直接告诉 PA “这次的结论发给小梨的微信和本机 Web”。PA 可在可信最终回复的 V2 控制块顶层指定 `recipients`，用本轮提供的连接 ID 列表**替换**默认去向。要保留原对话也须把它列入。同一委托的后续交付沿用选择，不改变其他请求或已保存的规则。以 `[quiet]` 开头时只保留后台记录，本次不向 IM 推送。多目标交付的 Worker 回报补送时跳过已确认发送的目标。

## 查看与排查

- “Pasa Club → Pasa → 对话”（`#pa`）汇总 Web 和私聊，可按渠道、对方、关键词或失败状态筛选。筛选只影响显示，底部输入框始终从 Web 发起消息。当前进程保留最近 300 条。同一主账号和任务库下重载设置会保留列表，退出后清空。任务、记忆等另行持久化。
- “已发送”表示本机记录或平台接受发送，不代表已读。多个目标分别显示投递状态。连接异常时检查对应账号和网络。Web 启动时若缺少部分环境变量，会先跳过缺少凭据的连接，并暂停本次运行的定时规则。补齐后重启。

## Telegram

```json
{ "id": "channel-telegram", "config": { "accountId": "123456", "ownerId": "789012" } }
```

准备专用机器人，设置 `TELEGRAM_BOT_TOKEN`。如需指定其他环境变量名，设置 `tokenEnv`。两个 ID 都是十进制字符串，分别对应机器人的数字 ID 和绑定用户的数字 ID。绑定用户在 Telegram 中先向机器人发起私聊。

插件用 [getMe](https://core.telegram.org/bots/api#getme) 校验机器人身份，再以 [getUpdates](https://core.telegram.org/bots/api#getupdates) 长轮询消息。它会消费尚未确认的更新，包括启动前平台暂存的消息。不要与已有 webhook 或其他轮询进程共用机器人。网络错误连续重试三次仍失败时结束接收，排查网络、账号和重复监听后重启。回复使用 [sendMessage](https://core.telegram.org/bots/api#sendmessage)，原消息不存在时仍只发往绑定私聊。

## 飞书与 Lark

两者使用不同的自建应用、租户、凭据、回调地址和 API 域名。每个应用启用机器人能力、接收单聊消息与以机器人身份发送消息的权限，订阅 `im.message.receive_v1` 事件。当前的 Pasa 插件使用服务器推送，需要开启 Encrypt Key。

飞书或 Lark 无法直接访问你电脑上的 `127.0.0.1`。可在运行 Pasa 的机器上设置反向代理，让它接收公网 HTTPS 请求，再把对应路径的 POST 请求转给 Pasa 的本机消息端口。保留原始请求体和 X-Lark 请求头。不要转发控制台端口、`/api` 或其他路径。

例如使用飞书时，在平台登记 `https://bot.example.com/feishu`（换成自己能接收平台推送的域名），将这条路径的 POST 请求转发到 `http://127.0.0.1:8787/feishu`。使用 Lark 时路径改为 `/lark`，本机默认端口改为 `8788`。自定义端口后，以页面显示的本机地址为准。

| 插件 | 接口域名 | 本地端点 | 环境变量前缀 |
| --- | --- | --- | --- |
| `channel-feishu` | `open.feishu.cn` | `http://127.0.0.1:8787/feishu` | `FEISHU_` |
| `channel-lark` | `open.larksuite.com` | `http://127.0.0.1:8788/lark` | `LARK_` |

```json
{
  "id": "channel-feishu",
  "config": {
    "accountId": "cli_app",
    "tenantId": "tenant_key",
    "ownerId": "ou_owner",
    "conversationId": "oc_private"
  }
}
```

使用同一应用对应的 App ID、租户 key、绑定用户的 open_id 和单聊 chat_id。可在平台的 API 调试台核对这些标识。设置带前缀的 `APP_SECRET`、`VERIFICATION_TOKEN`、`ENCRYPT_KEY`，例如 `FEISHU_APP_SECRET`。可在 config 中用 `appSecretEnv`、`verificationTokenEnv`、`encryptKeyEnv` 改变量名，用 `port` 改端口。每条推送连接使用不同的本机端口，填 `0` 使用默认值。

1. 启动渠道接收后再到平台校验 URL。加密 challenge 通过 Verification Token 校验后原样返回。
2. 消息事件要求签名、五分钟内的请求时间戳、加密正文、正确的 token 与绑定身份。需保持主机时间同步。私聊事件进入最多 64 项的内存队列，满时返回 HTTP 503。平台收到 HTTP 200 时，输入可能仍在队列中。此时进程突然退出可能丢失尚未处理的输入。
3. 只有本次进程中最近验过身份的 1024 条消息可作为原生回复目标。重启后回到已绑定的私聊发送。应用访问令牌只在内存按有效期缓存。长文本会拆分，若中途断线，重送可能重复部分内容。

参考官方的[事件解密与验签](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case)、[应用访问凭据](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token)、[发送消息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create?lang=en-US)及 [Lark 消息接口](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/introduction)。

## 验证范围

在项目根目录执行以下命令。

```sh
npm run build
node --test test/m2-im-settings.test.mjs test/m2-im.test.mjs test/wechat-login.test.mjs test/wechat-transport.test.mjs test/multi-im.test.mjs
```

测试使用模拟平台响应、本地回调和虚构账号，覆盖微信二维码、验证码、凭据过期、双机器人同号消息、重启续接、独立上下文及多目标补送。真实微信扫码和各平台端到端收发仍待账号联调。
