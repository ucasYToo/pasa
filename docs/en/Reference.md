# Pasa reference

[Back to README](../../README.md) · [v0.3.0](Release-Notes-0.3.0.md) · [简体中文](../Reference.md)

[Offline installation](#offline-installation) · [Run from source](#run-from-source) · [Updates](#update-pasa-through-npm) · [Commands](#chat-commands) · [Web console](#web-console) · [Webhooks](Webhooks.md) · [Recovery](#state-and-recovery) · [PA protocol](#pa-reply-protocol-v2) · [Development](#local-development) · [Plugins](#write-a-plugin)

## Offline installation

Download [pasa-cli-0.3.0.tgz](https://github.com/ucasYToo/pasa/releases/download/v0.3.0/pasa-cli-0.3.0.tgz) from GitHub Releases. Open a terminal in the download folder. The archive bundles its runtime dependencies, so you can install and try it offline.

```sh
prefix="$HOME/.local/pasa"
npm install --offline --ignore-scripts --global --prefix "$prefix" ./pasa-cli-0.3.0.tgz
export PATH="$prefix/bin:$PATH"
pasa --version
pasa --demo
```

Open the printed URL and send `/job Count items: tea, juice, water` in **Pasa Club → Pasa → Chat**. Watch a simulated Worker count the items, Shadow review the result and PA report **3 items**. Press Ctrl+C to stop and discard the demo data. The PATH change applies to this terminal. In a new one, use `"$HOME/.local/pasa/bin/pasa"` or add that directory to your PATH.

## Operating principles

**You delegate to PA. PA owns the outcome.** IM is the everyday interface. The Web console opens on Overview for monitoring, management and manual intervention. The host handles delivery, persistence, recovery and traceability. Prompts and agents guide tone, methods, assignment and when a reminder is worthwhile. PA should be able to discover, perform and verify routine administration.

1. Ordinary chat messages and scheduled requests enter PA and Shadow together. Each has its own FIFO queue and ongoing session. Receiving a copy needn't trigger inference immediately. PA uses no tools and reports queue status when busy. Shadow also receives PA's replies.
2. PA answers directly when it can. If it needs evidence, it acknowledges the request first and consults Shadow. Shadow builds on its preparation and returns evidence and advice. PA then answers or delegates. A clear assignment can go straight to a Worker. You can keep chatting while you wait.
3. **Only PA can start Worker jobs.** Chat, the Web delegation button, `/job`, timers, Shadow checks and Worker reports are inputs to PA. Headers carry the source, essential job identity and notification guidance. Only when a turn starts does the host add the latest and next job numbers. If 108 is the latest, PA can assign 109 and 110. The host validates and atomically commits the entire batch before the next turn. It maintains routing, idempotency, causal links and session recovery.
4. Shadow hears about job starts and finishes. The Worker report and Shadow's advice return to the same PA queue as two attributed inputs. PA alone delivers the result. Finishing a run doesn't guarantee the goal was met. Every assignment gets a new number, even when continuing a Worker session. Recovering an interrupted job or redelivering an existing report keeps its number.
5. Scheduled requests go to the same PA as user messages. Choose conditional, required or quiet notification. Name a Worker in the prompt if needed. Replies normally follow the incoming message. Schedules can target several recipients. PA can choose destinations in its final reply, and the host retains the originating account and follow-up route. Only trusted final replies are parsed. People see the text and the host handles trailing actions. A leading `[quiet]` suppresses that notification alone. The console keeps the result and valid actions still run. Basic and custom heartbeats wake Shadow. It can flag `[!important]` for PA to assess.
6. Pasa indexes memory at startup. You own personality and agreements. PA decides which facts and to-dos to keep. Shadow maintains shared memory and its own notes. At the configured time PA receives a final message for the shift with Shadow's notes. A successful write starts new PA and Shadow sessions. Failure preserves the old sessions. Workers keep theirs. Startup, restart, new sessions and daily rollover have distinct cues. Set greeting preferences in the startup prompt.

See [message flow and reply protocol](PA-Interaction.md), [schedules and heartbeats](Schedules.md) and [daily memory and handoff](Daily-Memory.md). Developers should also read [AGENTS.md](../../AGENTS.md) (Chinese).

## Run from source

At the root of a checkout, run `npm ci` and `npm run web -- --demo`. Installing build dependencies may require network access. For a persistent offline example use `npm run web -- examples/local.json`. Use a signed-in runtime for natural conversation and self-configuration. Run `pasa --help` for startup options after installation.

Use Node.js 22.13+ and npm 10+. Node 22 may warn that built-in SQLite support is experimental. If you're already signed in to DeepSeek Harness Desktop, Claude Code and Codex on this machine, try the three-runtime setup.

```sh
npm ci
npm run web -- examples/team-en.json
```

1. Open the local URL printed in the terminal. The console starts on **Overview**. The console defaults to English. You can switch to Simplified Chinese. The browser remembers your choice. Under **Settings → Channels**, add private chats as needed. Scan a QR code for WeChat. For other platforms enter the account and environment variable names for credentials. You can use Web without a bot.
2. Select a role on Overview to open the primary session, Shadow or a member's settings. In **Pasa Club**, click the avatar of Pasa, Shadow or any Worker to choose a [cat and theme](Crew-Art.md) for that member. Avatar changes take effect on save. Use **+** to create a member or choose a template under **Manage team**. The [team template](../../examples/team-en.json) uses DeepSeek for PA and general help, Claude Code for editing and Codex for code analysis and a separate [public web search](Workers.md#public-web-search) role. On a new instance you can also ask “Help me create a Worker.”
3. Click the PA, Shadow or Worker avatar, open settings and choose a [runtime, model and reasoning effort](Runtimes.md#models-and-reasoning-effort). Save and reload to apply. Shadow follows PA by default or can use Codex, DeepSeek Harness or Claude Code independently. Shadow's patrol settings control asynchronous checks, proactive monitoring, activity sharing and budgets. File monitoring requires an explicit file and keyword in the watch settings.
4. Select a role in **Pasa Club** and write its working instructions in Settings. Save the relevant page and reload once conversations, jobs and checks finish. A `.settings.json` file beside the job database stores changes. Example templates stay unchanged. Restart the process after changing environment variables.
5. Send “Ask the editor to turn ‘The morning breeze is cool’ into a short poem in the background” via IM or **Pasa Club → Pasa → Chat**. Connections share PA, jobs and memory by default. Replies, checks and results follow the message source unless PA selects another recipient as requested. A connection with independent context has its own sessions, jobs and memory. The local administrator still sees the messages.

Try “Have Shadow summarize ongoing jobs in a casual tone at 9 every weekday morning.” Then say “Move that to 9:30” or “Pause it for now.” Verify the change in **Tasks → Schedules**. Use a real runtime with structured replies. You can skip onboarding. See [startup prompts and conversational management](M2.md#startup-prompts-and-conversational-management).

You can also choose one real runtime or the offline echo. With IM configured, `npm start` runs the receiver and `npm run web` adds the local console. Without IM, `npm start` opens the interactive CLI.

| Runtime | Web console with optional IM | CLI or configured IM |
| --- | --- | --- |
| Codex app-server | `npm run web` | `npm start` |
| Claude Code | `npm run web -- examples/claude.json` | `npm start -- examples/claude.json` |
| DeepSeek Harness | `npm run web -- examples/deepseek.json` | `npm start -- examples/deepseek.json` |
| Offline streaming echo | `npm run web -- examples/local.json` | `npm start -- examples/local.json` |

Web defaults to `127.0.0.1:4173`. Use the URL printed in the terminal. Use `pasa --web --port 4175` for a specific port or `--port 0` for a free one. Changing the port keeps the same data. Give each new instance its own working directory and database. To set the port in a profile, add `{ "id": "channel-web", "config": { "port": 4175 } }` to `plugins`. Run one entry point per database at a time. See [Remote console](#remote-console) for password login and cloud hosts.

**Stopping Pasa**　`pasa --web` runs in the foreground. Keep its terminal open while you use it. Press Ctrl+C there, click the power button in the top bar, or choose **Settings → Service & accounts → Stop Pasa**. For a console without password login, you can also run `pasa stop` for port 4173 or `pasa stop --port 4175` with the actual Web port. This stops that instance, including IM and schedules. Active tasks may be interrupted. [Start at login](Autostart.md) keeps its current setting.

[Runtime setup and verification](Runtimes.md) covers local login for all three providers. On macOS, Pasa looks for the desktop app's bundled `dsh` first. Sign in through the app. If `DEEPSEEK_API_KEY` is already set, use `"provider": "deepseek-account"` to select the desktop account explicitly. All three real runtimes send model inputs to their respective services. The offline echo is useful for testing jobs, persistence and file monitoring. Use `/job` to request a job there.

## Mesh hub

Direct LAN and Tailscale connections need no hub. If nodes cannot reach each other, run `pasa hub` in a dedicated directory. This starts only the hub. It listens on `127.0.0.1:43940` by default and uses native TLS over TCP. Use `--host` to select an address or `--port 0` for an available port. In another terminal in the same directory, run `pasa hub code mesh.example.com:43940` with a reachable hostname and the actual port. The output is a reusable, privileged join code. Keep it out of PA chats. A separate single-use invitation grants delegation rights. See [deployment, three local processes and credential rotation](Mesh.md#self-hosted-hub).

## Remote console

The console has one administrator password. A signed-in browser can view chats, inspect memory, change settings, assign work and stop the host. The password controls Web access only. It grants no new IM connections. Check **Settings → Network** for the active listener and login policy.

| Where you connect | Command |
| --- | --- |
| Same computer, no password | `pasa --web` |
| Same computer, password required | `pasa --web --password` |
| Trusted private network or VPN | `pasa --web --host 0.0.0.0 --password` |
| Internet via an HTTPS proxy on the same machine | `pasa --web --origin https://pasa.example.com --password` |

With `--password`, type a unique password of at least 12 characters at the hidden prompt. Keep it out of the command line. For unattended use, replace `--password` with `--password-file /path/to/password` (one UTF-8 line, up to 1024 bytes, readable only by the service account), or supply `PASA_WEB_PASSWORD` through your process manager. Use one source. [Start at login](Autostart.md) needs the file option. Restart with the same options each time. Restarting after changing the password invalidates old sessions.

**Private network.** `0.0.0.0` binds all IPv4 interfaces. Open `http://<private-server-IP>:4173` in the browser, replacing the IP and any custom port. Restrict the firewall to trusted devices. HTTP carries passwords and session cookies in clear text. Keep this port off the public internet.

**HTTPS.** Point your domain at the proxy and configure TLS there. Use your actual public origin, including any nonstandard port, with no path. Keep Pasa on loopback. Proxy the whole site at the domain root, preserving the public `Host`, browser `Origin` and streaming responses for `/api/events`. A minimal [Caddy configuration](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) on the same machine is shown below.

```caddyfile
pasa.example.com {
    reverse_proxy 127.0.0.1:4173
}
```

With `--origin`, visit the HTTPS address. A direct request with a different Host is rejected. Pasa does not issue certificates. The [session cookie](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) is HttpOnly, SameSite=Strict and Secure in HTTPS proxy mode. Sign-in expires after 12 hours. Save your edits before signing out in the top bar. This disconnects tabs sharing that session, leaving Pasa running. To stop a protected instance, use its power button or Ctrl+C in the launch terminal.

## Update Pasa through npm

`npm run pack:local` builds a local package for offline installation. For global npm installs on macOS and Linux, set a trusted `PASA_UPDATE_REGISTRY` and choose an update mode under **Settings → Service & accounts**. By default Pasa checks daily. Shadow assesses changes and PA asks when an update looks worthwhile. For ongoing automatic installs, tell PA “Install stable Pasa releases automatically from now on” or send `/update mode auto`. Verified updates take effect on the next launch. Active conversations and jobs continue.

GitHub Releases hosts the downloadable archive. Automatic updates require a separately configured registry. When running from source, the update panel explains why installation is unavailable. It leaves the checkout unchanged. See [installation, updates and recovery](Updates.md).

## Chat commands

Enter these lines on Web or in the CLI. Substitute the job ID you actually receive.

```text
/remember language English
In the background, explain tides to a child and include an observation experiment
Say good morning in my preferred language
/jobs
/show j1
/trace j1
```

| Command | Effect |
| --- | --- |
| Plain text, `/new` | Continue talking to PA or start a fresh session |
| `/job [--worker ID] [--key KEY] GOAL` | Ask PA to delegate. You get a number once PA dispatches the job |
| `/jobs`, `/show j1` | Inspect status, original goal and saved output |
| `/cancel j1`, `/resume j1` | Cancel or explicitly resume interrupted work |
| `/update`, `/update check`, `/update install VERSION` | Show version and status, check for updates or install a checked version |
| `/remember NAME VALUE`, `/memory`, `/forget NAME` | Create or update, list or remove quick preferences |
| `/trace`, `/trace j1`, `/trace TRACE_ID` | Replay the latest trace or inspect a job or trace timeline |
| `/trace runtime codex`, `/trace session SESSION_ID` | Filter events by runtime or session |
| `/checks`, `/dismiss r1` | Inspect asynchronous checks or cancel a pending check |
| `/watch release.md stable`, `/goals` | Watch a file for keyword changes or inspect budget and status |
| `/check`, `/history g1` | Check now or inspect findings and evidence |
| `/pause g1`, `/follow g1`, `/unwatch g1` | Pause, resume or revoke a watch and delete its research history |
| `/activity` | Inspect delegated work and authorized external sessions |
| `/help`, `/exit` | Show help. CLI-only `/exit` interrupts work and quits. End of piped input waits for queued deliveries. |

## Web console

| Where | What you can do |
| --- | --- |
| Overview `#overview` | Open PA, Shadow or a Worker. Check active jobs, queued messages, today's usage, seven-day trends and recent results. See [metric definitions](Execution-Trace.md#overview-metrics). |
| [Pasa Club](Workers.md) `#workers` | PA and Shadow stay pinned. Expand sessions under each Worker. The name shows its default runtime. Each list opens with five sessions and expands five at a time. Select a local member’s avatar to configure it. Paired remote Workers also appear here. Each new remote job starts a separate session. |
| Club → Pasa `#pa` | Read Web and IM in one conversation. Filter by source, correspondent, keyword or failure. Follow [primary traces](Execution-Trace.md) from request to assignment and report. Interrupt a turn or start a new session. Switching sessions cancels pending checks while dispatched Workers continue. |
| Club → Shadow `#shadow-agent` | Inspect copies, consultations, heartbeats, job starts and reviews in read-only chat. Open a message's trace to inspect that turn. Activity, memory and settings remain separate views. |
| Club → Memory | Locate the agent folder, edit local Markdown files, inspect revisions and restore them. A Worker's daily notes link to each run's final reply. See [role instructions and workspace skills](Daily-Memory.md). |
| **Settings → Memory review** | Handoff defaults to 03:00 on the Pasa host. Try asking PA “Review memory at 02:30 every day and prioritize open tasks.” To see results now, save your instructions and select **Review now**. This calls real models and writes memory files. Simulated runtimes skip reviews. |
| Settings → [Debug mode](Debug.md) `#settings` | Off by default. Expand individual PA, Shadow and Worker turns in traces for system instructions, actual input and final output. The choice persists with the job store across restarts. Recordings expire after seven days. |
| [Mesh](Mesh.md) `#mesh` | Optional, off by default. Set [consultation and dispatch](Mesh.md#three-independent-settings) separately for each direction. Choose deny, allow, receiving PA judgment or receiving owner approval for each. Outbound replies can go directly, via PA judgment or to the owner for review (default). Share only the Workers you select. Grants last until revoked unless you set [limits](Mesh.md#ongoing-and-temporary-access). Old `#pack` links still work. |
| Club → Search `#club-search` | Search messages, jobs, results and tool names. Use `#traces` to filter historical technical events by date, trace, session, runtime or job. |
| [Tasks](Schedules.md) `#tasks` | Configure PA schedules and Shadow heartbeats. Filter run history and click a job title to open its Club session. Authorized observations of local sessions are read-only. |
| Settings `#settings` | Choose PA and Shadow runtimes, models and effort, configure the shared workspace or follow the startup template. Use `#channels` for private chats and `#goals` for [file watches](Goals.md). |

Choose PA's directory under **Settings → Workspace & runtime**. Type a path, browse folders on the Pasa host or filter the current folder. All directory pickers support creating folders. Shadow shares PA's directory. Ordinary Workers default to `<PA directory>/workers/<member ID>`. Set or restore a [member's default directory](Workers.md#working-directories) in Club. For a new Worker session, the composer's folder button selects a temporary host directory. Pasa saves it with the job. Continuations keep the original directory even after default changes and report an error if it's missing.

Existing bookmarks such as `#chat`, `#sessions`, `#shadow-session`, `#memory` and `#prompts` still open the corresponding member and tab in Club. Press ⌘K or Ctrl+K to search for a setting, member or job. Try `WeChat`, `autostart` or an exact task ID such as `#12` or `j12`. Use arrows and Enter to navigate or Esc to close. Club can filter active sessions or unread results.

Delegating from Tasks takes you to PA chat for the acknowledgment, clarification or job card. If submission fails the form keeps your request. Overview links recent messages and their traces separately. Select interrupted work to review the matching records before choosing whether to resume.

On a persistent macOS or Linux instance, open [Settings → Local observation](Hooks.md) and turn on Claude Code, Codex or DeepSeek Harness (DSH). **One switch covers all working directories** that use the same runtime configuration. Review Pasa’s commands in Codex via `/hooks`. Quit DSH before changing its switch and reopen it afterwards.

In **Pasa Club → Local sessions**, select a runtime to see read-only conversations and traces across repositories. Pasa keeps new prompts, final replies and step metadata locally for seven days. It skips Pasa-managed sessions and does not scan history. Switching off removes this instance’s registration and hides the records.

Shadow heartbeats can use a snapshot of active jobs. Customize patrols through instructions. Arbitrary scheduled scripts remain unavailable. Executor plugins can implement approvals.

**Tasks → [Webhook](Webhooks.md)** accepts an authenticated POST or a signed GitHub Actions failure. PA can answer directly or delegate one read-only job to the selected Worker. Follow the event ID to its trace. To expose just one webhook, use the [single-path proxy example](Webhooks.md#https-for-one-webhook).

## State and recovery

The [default configuration](../../examples/codex.json) uses one Codex stdio app-server, routing by thread and turn. The sandbox is read-only by default. In [Pasa Club → local Worker → Settings](Workers.md#codex-workspace-writes), choose Codex explicitly for a regular Worker and enable `workspaceWrite` to let it edit files and run tests. PA resumes its primary session by working directory and handles messages in order. The built-in executor runs up to three independent sessions concurrently, serializing jobs in each Worker session.

Delegate in natural language or send `/job --key tides Explain tides` through Web, IM or CLI. PA may delegate, clarify or answer directly. The host validates, saves and numbers jobs declared in trusted final replies. The offline example's fake PA responds deterministically to `/job`. Disabling `assistant.config.allowModelDispatch` stops new assignments from all entry points.

- The default database is `.pasa/pasa.sqlite` under the working directory. Job goals and outputs, Shadow reviews, PA reports, checks and answers, session IDs and delivery routes are stored locally in plain text. Service memory keeps the last 300 Web and IM messages combined and a separate 300 processed Shadow turns. Settings reloads preserve these lists for the same database and primary account. Process exit clears them. Shadow still shows times and states for historical observations. Debug mode also stores bodies locally in plain text. Turning it off stops recording. Existing entries expire on schedule. Model providers have separate retention policies.
- At startup PA indexes shared memory and quick preferences, then reads Shadow's handoff summary and current shift notes. When resumption is available, ordinary conversations reinject memory only after changes. Headers carry the latest and next job numbers. Ordinary Workers keep [their own startup files and memory](Workers.md#worker-startup-files) by member ID. Public web search skips memory. Shadow can use notes to locate past reports. Open `.pasa/agents/pa/` or `.pasa/agents/shadow/` to edit `SOUL.md` and the files under `memory/`. Open `CLAUDE.md` or `AGENTS.md` for role responsibilities, message formats and tested replies. Core memory loads at startup. Topic notes are searchable on demand and raw sources require an exact path. Quick preferences live in `pa/preferences.json`. See [memory and local API](M2.md#memory-and-local-api).
- [Manual reviews and daily handoffs](Daily-Memory.md) update core memory, topic notes and raw archives. A manual review covers the shift so far and keeps sessions and Shadow’s daily notes intact. The scheduled review still merges later progress. PA and Shadow start new sessions only after a successful handoff.
- In **Pasa Club**, select a regular Worker and open **Settings** to switch memory review on or off. You can also ask PA to change it for one member. By default, Shadow reviews each member’s final replies from successful jobs across all sessions in the shift. Turning review off preserves existing memory and leaves jobs and daily notes unchanged. Public web search Workers always skip review.
- v2 deduplicates within the original request, allowing distinct messages with the same goal. Explicit `/job --key` and legacy v1 keys are unique across the database. Conflicts raise errors.
- After restart, `queued` jobs continue automatically. Formerly `running` jobs become `interrupted`. Check the job, then use `/resume j1`. With a durable session the executor resumes the thread for a continuation turn. Without one, explicit recovery restarts from the original goal. A runtime disconnect affects only the relevant jobs in the built-in multi-Worker executor.
- Terminal state and delivery receipts persist separately. Delivery means terminal output, enqueueing in the current Web message queue or a successful platform send. Pasa doesn't track user reads here. Exiting between output and acknowledgment may repeat a saved result after restart. Redelivery never reruns the job.
- Traces record structured metadata and support subscriptions and cursor-based replay. See [fields, metrics and collection boundaries](Execution-Trace.md).
- [Local session observation](Local-Task-Collection.md) feeds developer traces, activity and Shadow wake-ups from the same events. Collection is off by default. Set the assistant's `config.shareActivity: true` separately to include the runtime, status and update time of authorized external sessions in PA and Shadow observations.

## PA replies

### PA reply protocol v1

Ordinary chat needs only text. The Codex adapter trusts the final assistant message in the `final_answer` phase of the matching thread and turn. PA may append a control block at the end.

```text
I'll handle the explanation and the experiment separately.
<<<PASA_ACTIONS_V1>>>
{"jobs":[{"key":"tide-explanation","goal":"Explain what causes tides"},{"key":"tide-demo","goal":"Design a tide observation experiment"}]}
<<<END_PASA_ACTIONS>>>
```

The host buffers output until successful completion and parses trailing markers on their own lines. Adapters with native structured output can provide `structuredReply` at a trusted terminal event, shaped as `{ version: 1, text, jobs }`. An empty array works for ordinary conversation. Stream fragments, code examples, quotations, tool results and Worker output have no dispatch authority.

A batch holds up to eight jobs. Each accepts only `key` and `goal`. Model keys have a separate `pa:` prefix. A replay must reuse the same keys and goals. All jobs go through the same executor. The host configures access and working directories. After validating the entire batch, the host queues it in one SQLite transaction. The primary conversation receives the text and actual IDs or a failure notice if validation or submission fails. Interruption discards incomplete control blocks. See the [parser](../../packages/core/src/reply.ts) and [interaction tests](../../test/assistant.test.mjs).

### PA reply protocol v2

For [incoming Mesh requests](Mesh.md#permission-for-each-launch), submit at most one job with an explicit `workerId` and `permission` and the original `goal`. Local continuation, rerouting and management actions are unavailable. The continuation example below applies to ordinary local requests.

PA defaults to v2 and still accepts v1. If 108 is the latest job number, PA could ask the original Worker to continue job 105 as follows.

```text
I'll ask the same reviewer to check the new figures and get back to you.
<<<PASA_ACTIONS_V2>>>
{"jobs":[{"id":109,"continueFrom":105,"goal":"Verify the two additional rows"}]}
<<<END_PASA_ACTIONS>>>
```

IDs must be consecutive starting at the next number supplied for the turn. Use `workerId` for new work, `continueFrom` to continue and `etaMinutes` only for a reliable estimate. `<<<PASA_ACTIONS_V2>>>` supports mutually exclusive `jobs`, `shadow` and [`manage`](M2.md#startup-prompts-and-conversational-management) actions, optionally with `suggestedReplies`. Selecting a suggestion in Web fills an editable draft. CLI and IM display text. Ordinary replies need no machine fields.

Top-level `recipients` selects one or more destinations for this reply and follow-up delivery. `manage.recipients` persists a schedule's destinations. Both use the connection IDs supplied by the host for this turn. See [reply destinations](PA-Interaction.md#reply-destinations).

By default, each ordinary message triggers Shadow observation and online runtimes also notify Shadow when work starts. Each result gets a Shadow review and a PA reporting turn. These can add model usage. Under **Pasa Club → Shadow → Settings**, turn off parallel observation and review in the patrol policy to retain message copies and PA reporting alone.

Once a report exists, try “Acknowledge now, then ask Shadow to verify the figures in j1.” Continue chatting once you receive `r1`. Shadow looks for evidence in completed jobs and explicit memory. Its findings queue in the same PA conversation. PA considers newer messages, answers with sources or delegates further work. See [protocol, states and limits](PA-Interaction.md) and [M2 checks](M2.md).

## Local development

The root contains `.nvmrc`. Tests use temporary SQLite databases, fake runtimes and simulated stdio services and can run offline.

```sh
npm run build
npm test
npm run check:release
npm run demo
npm run demo -- examples/stream.json "Hello, Pasa."
```

The demos print `echo: Hello, Pasa.` and `stream: HELLO, PASA.` respectively. Supply your own configuration and input with `npm run demo -- examples/echo.json "Hello"`. Demos and tests build the workspace automatically.

| Package | Responsibility |
| --- | --- |
| `@pasa/types` | Plugins, configuration parsers, service keys, versioned event contracts, runtime and channel types |
| `@pasa/kernel` | JSON loading, configuration and dependency validation, startup and teardown, service registration and event dispatch |
| `@pasa/core` | Session and PA plugins handling context, queues, recovery, delivery and trace correlation |
| `@pasa/runtime-codex` | Thread creation, resumption, interruption and stream normalization through app-server |
| `@pasa/store-sqlite` | File-based memory plus jobs, sessions, asynchronous checks and traces |
| `@pasa/executor-local`, `@pasa/executor-workers` | Single-executor contract and [named Workers](Workers.md) with separate session recovery points |
| `@pasa/pack` | [Mesh](Mesh.md) device discovery, pairing, grants, direct or hub transport, delegation to a designated Worker, job correlation and result delivery |
| `@pasa/runtime-fake-echo`, `@pasa/runtime-fake-stream` | Interchangeable test runtimes. The stream variant supports chunks, interruption and in-process resume handles |
| `@pasa/runtime-claude`, `@pasa/runtime-deepseek` | Claude Code and DeepSeek Harness adapters sharing `runtime-process` for subprocess management |
| `@pasa/channel-web`, `@pasa/channels-im` | Local console and private chat connections |
| `@pasa/channel-webhook` | Webhook authentication, event storage, deduplication and recovery |
| `@pasa/observer-hooks`, `@pasa/shadow-goals` | Authorized local events and ongoing file watches |
| `@pasa/cli` | Plugin catalog, interactive CLI and single-turn demos |
| `@pasa/testkit` | Reusable runtime contract tests |

## Configuration and versions

JSON configurations have top-level `schemaVersion: 1` and `plugins`. Each plugin entry requires `id` and accepts `enabled`, `optional` and `config`. Plugins default to enabled and required. Core always consumes `pasa.runtime` in the examples. Switch configuration files to choose its implementation.

A plugin manifest declares concrete SemVer versions in `version` and `provides`. The Kernel plugin API is `1.0.0`. Plugins specify their compatibility range in `apiVersion`. Consumers declare ranges in `requires.plugins` and `requires.services`. Only one enabled provider per service ID is allowed.

Before starting, the Kernel validates configurations, providers, versions and dependency cycles and parses all enabled plugin settings. Disabled entries may reference unregistered plugins. Optional plugins whose setup fails and cleanup succeeds appear in the startup report's `skippedPlugins`. Optional dependents are skipped too. A required dependent failure rolls back the whole group. Invalid configurations and dependency graphs always block startup.

## Write a plugin

Follow the [plugin development guide](Plugins.md) or run `npm run build --silent && node examples/plugins/run.mjs`. The example connects two plugins, counts turns, and tests shutdown order without a live account.

Define built-in and third-party plugins with `definePlugin`. The host adds them to the `Kernel` catalog and configuration enables them. An optional `schema.parse` validates and converts raw configuration into typed setup input. Keep parsing free of side effects. Register cleanup with `onDispose` immediately after acquiring each resource during setup.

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

- `provide` is available only during setup. Register all declared services. Plugins can `get` declared service dependencies and services they have registered themselves.
- Contract packages use `defineEvent` to specify names, schema versions and payload types. `emit` awaits handlers in subscription order and aggregates errors. `on` returns an idempotent unsubscribe function.
- `Kernel.stop()` unloads plugins in reverse order. Each plugin removes subscriptions, releases resources in reverse registration order and unregisters services. Cleanup still has access to live upstream services. Plugins finish their own in-flight handlers. Restart with another configuration after stopping.
- `testRuntimeProvider(name, start)` registers shared contract tests covering capability discovery, text and terminal events, cancellation isolation and declared interrupt and resume support. Adapters use `AbortSignal` for turn cancellation and support repeated `close` calls. Declare `resumeScope` for cross-process recovery.
- For custom approvals, provide a `JobExecutor` under `jobExecutorKey` and implement policy in `execute`. Register the plugin in the CLI catalog, enable it and remove the built-in executor from configuration. PA keeps using the same service.

## Technical choices

- npm workspaces and TypeScript project references give packages explicit boundaries, declarations and dependency-aware builds. Node's test runner covers Kernel integration and runtime contracts.
- The Kernel manages plugin scopes and subscriptions and uses `semver` for version ranges. A static catalog and JSON configuration make startup order and activation inspectable. In-process plugins run with host privileges. Service declarations constrain contract-level access.
- Built-in `node:sqlite` uses unique keys and state-conditional updates for job claims, deduplication and delivery receipts. Recovery data and traces live in separate tables.
- Three real runtimes and two test doubles implement `RuntimeProvider`. `ChannelAdapter` models per-connection conversation addresses, external identities and messages for Feishu, Lark, WeChat and Telegram.
- Pasa uses the [MIT license](../../LICENSE). See [third-party notices](../../THIRD-PARTY-NOTICES.txt) for bundled dependencies.
