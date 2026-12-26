# Private chats and local Web

[简体中文](../IM.md) · **English**

Pasa can connect to several private chats at once, including two separate WeChat bots. **Each connection binds one bot to one user.** It accepts text from that user's private chat and ignores groups and attachments. Suggested replies appear as text you can copy and send yourself.

| Channel | Connection method | Public receiver required? |
| --- | --- | --- |
| Local Web | Browser connects to the local service | No |
| WeChat | Scan a QR code, then Pasa long-polls via iLink | No |
| Telegram | Pasa polls a dedicated bot | No |
| Feishu and Lark | Each app pushes to its own callback port | Yes, forward only the message callback |

These settings cover messaging. Model web access and Worker resumption depend on the runtime. Keep the local console off the public internet.

## Set up a connection

1. Start Web at the project root. For example, with Codex configured, run `npm run web -- examples/codex.json`. Open the URL in the terminal and go to **Settings → Channels** (`#channels`).
2. Select a platform and add a connection. Give it an identifiable label such as “Alex”. Enable independent context if needed. Use a different bot for each additional chat on that platform.
3. For WeChat, follow the QR steps below. On other platforms enter **environment variable names** in credential fields. Blank fields use the platform defaults. Give each bot its own variable names and credentials. Keep secrets out of forms, chat, configuration files and the repository.
4. Save settings and reload to apply. For missing variables, set them in the environment that starts Pasa and restart the process. Check each connection's status. Send a test message from the corresponding private chat and verify who gets the reply.
5. To disconnect, remove the entry, save and reload. Revoke authorization on the platform too if needed. For Feishu and Lark, disable the matching event subscription and reverse proxy.

You can put the Telegram, Feishu and Lark examples below in the local startup template's `plugins` array. Its first IM connection (`primary`) shares context with Web. Changing or removing that binding switches data spaces and pauses schedules and heartbeats. Add connections through Web to keep the existing primary binding.

## WeChat

1. Choose Add WeChat and generate a QR code. Scan it from the account to bind and confirm on your phone. If prompted for a numeric verification code, follow your phone's instructions and enter it in the local pairing window.
2. Save and reload after pairing. Send a text to the bot from WeChat before testing scheduled notifications. For a second connection, add WeChat again, scan a separate code and check that it returns a different bot account.
3. Generate a fresh code if the previous one expires. For an expired binding, edit the connection, scan again and reload the service. Reload even when reauthorizing the same account.

The plugin implements pairing and text messaging using [Tencent's public WeChat iLink protocol](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md). Each bot and user pair has its own polling cursor, deduplication markers and reply context. A late job result can use its original message context even after several new messages. Proactive messages use the latest available context for that connection. Whether the platform accepts sends without context still needs a live test.

Pairing credentials are stored separately under `<settings-file>.wechat/` on the host. Settings reference only the bot and user IDs. With an in-memory database, credentials last until process exit. Removing a connection stops polling and leaves any existing local credential files in place. Protect that directory and the local database.

## Shared or independent context

- **Shared by default.** Shared chats and local Web use one PA, Shadow, job store and memory. Later replies may refer to material from other shared connections. Use this only when everyone is comfortable sharing context.
- **Independent context.** The connection has its own PA, Shadow, jobs and memory. Replies go only to that connection. It receives no shared schedules, proactive notifications, shared-instance management actions or local observation stream. Local administrators can still see its messages. Runtime settings, Workers and working directories may remain shared. Use separate execution environments when you need filesystem isolation.

## Message destinations

| Event | Default destination |
| --- | --- |
| Private or Web message, asynchronous check or Worker result | PA delivers to the original conversation |
| Startup greeting or proactive reminder | The proactive notification destination in Settings → Channels |
| PA schedule | [Recipients on the rule](Schedules.md#choose-recipients), falling back to proactive notification settings |

Automatic routing (`notifyId` set to `auto`) selects the only shared IM connection if exactly one exists. With none or several, messages stay on local Web. You can explicitly choose Web or a particular shared connection. A greeting after `/new` defaults to the conversation that issued the command.

Try “Send this conclusion to Alex on WeChat and to local Web.” In its trusted v2 final reply, PA can set top-level `recipients` using the connection IDs available this turn. The list **replaces** the default, so include the original chat to keep it. Follow-up delivery for the same assignment uses this selection. Other requests and saved rules stay unchanged. A leading `[quiet]` keeps the console record and suppresses IM for that reply. When retrying delivery of a Worker report, Pasa skips destinations that already acknowledged receipt.

## Inspect and troubleshoot

- **Pasa Club → Pasa → Chat** (`#pa`) combines Web and private messages. Filter by channel, sender, keyword or failure. Filters affect display only. The composer always sends from Web. The process keeps the latest 300 messages across settings reloads with the same primary account and database. Exit clears the list. Jobs and memory persist separately.
- Sent means the local service recorded the item or the platform accepted it. Read status is unknown. Each destination shows a separate delivery state. Check the account and network for an unhealthy connection. If environment variables are missing at Web startup, Pasa skips connections without credentials and suspends scheduled rules for that run. Supply the variables and restart.

## Telegram

```json
{ "id": "channel-telegram", "config": { "accountId": "123456", "ownerId": "789012" } }
```

Create a dedicated bot and set `TELEGRAM_BOT_TOKEN`. Use `tokenEnv` for a different variable name. Both IDs are decimal strings, respectively the bot's numeric ID and the bound user's numeric ID. The user must start a private chat with the bot first.

The plugin validates the bot via [getMe](https://core.telegram.org/bots/api#getme), then long-polls with [getUpdates](https://core.telegram.org/bots/api#getupdates). It consumes unacknowledged updates, including messages Telegram held before startup. Avoid sharing a bot with a webhook or another polling process. Reception stops after three consecutive failed network retries. Check connectivity, account details and competing listeners before restarting. Replies use [sendMessage](https://core.telegram.org/bots/api#sendmessage) and stay in the bound chat even if the original message is gone.

## Feishu and Lark

Use separate custom apps, tenants, credentials, callback URLs and API domains for each platform. Enable bot capabilities, permission to receive private messages and permission to send as the bot. Subscribe to `im.message.receive_v1`. The current server-push plugins require an Encrypt Key.

The platforms can't reach `127.0.0.1` on your machine. Run a reverse proxy on the Pasa host that accepts public HTTPS and forwards POST requests on the callback path to Pasa's local messaging port. Preserve the raw body and X-Lark headers. Never forward the console port, `/api` or unrelated paths.

For example, register `https://bot.example.com/feishu` with Feishu using your own domain. Forward POST requests for that path to `http://127.0.0.1:8787/feishu`. For Lark use `/lark` and port `8788`. If you customize the port, use the local URL shown in the console.

| Plugin | API domain | Local endpoint | Environment prefix |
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

Use the same app's App ID, tenant key, user's `open_id` and private `chat_id`. Verify them in the platform's API explorer. Set prefixed `APP_SECRET`, `VERIFICATION_TOKEN` and `ENCRYPT_KEY` variables, for example `FEISHU_APP_SECRET`. Override names via `appSecretEnv`, `verificationTokenEnv` and `encryptKeyEnv` in `config`. Set `port` for a custom port or `0` for the default. Each push connection needs its own local port.

1. Start the receiver before verifying the URL on the platform. After checking the Verification Token, Pasa returns the encrypted request's challenge value unchanged.
2. Message events require a signature, timestamp within five minutes, encrypted body, correct token and matching bound identity. Synchronize the host clock. The private-message queue holds up to 64 events in memory. A full queue returns HTTP 503. HTTP 200 may mean a message is still queued. A crash at that point can lose unprocessed input.
3. Only the latest 1,024 messages whose identities were verified in this process are eligible for native replies. After restart Pasa sends to the bound private chat. App access tokens are cached in memory until expiry. Long text is split. Retrying after a partial send can duplicate some parts.

See the platform guides for [event decryption and signatures](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case), [app credentials](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token), [sending messages](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create?lang=en-US) and [Lark messaging](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/introduction).

## Verification scope

Run at the repository root.

```sh
npm run build
node --test test/m2-im-settings.test.mjs test/m2-im.test.mjs test/wechat-login.test.mjs test/wechat-transport.test.mjs test/multi-im.test.mjs
```

Tests use simulated platform responses, local callbacks and fictional accounts. They cover WeChat QR codes, verification codes, expired credentials, identical message IDs across bots, restart recovery, independent context and retrying multiple destinations. Live WeChat pairing and end-to-end delivery on all platforms still require real-account testing.
