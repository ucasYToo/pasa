# Pasa · Personal Agent + Super Agent

**English** · [简体中文](README.zh-CN.md) · [npm](https://www.npmjs.com/package/pasa-cli) · [v0.3.0](docs/en/Release-Notes-0.3.0.md) · [Docs](docs/en/Reference.md) · [MIT](LICENSE)

**Hand off a task. Keep chatting. Get the result in the same conversation.**

Pasa coordinates **Codex, Claude Code and DeepSeek Harness** on your Mac or Linux machine. Send “Check my latest changes for missing tests” from your phone. Pasa delegates the review and sends you the findings. Open Pasa Club to follow the work step by step.

## Try it without a model account

With Node.js 22.13+ and npm 10+, run the demo without a global install.

```sh
npx --yes pasa-cli --demo
```

Open the URL printed in the terminal. Click **Try a task** on Overview, then press **Enter** to send the sample. The agents are simulated. After the package downloads, the demo works offline. **Ctrl+C** stops it and clears the demo data.

![Pasa Overview showing the primary agent, Shadow and a Worker after one demo job](assets/readme/overview-en.png)

<details>
<summary><strong>See the handoff in Pasa Club</strong></summary>

The sample sends `/job Count items: tea, juice, water`. The primary agent (PA) assigns the job, Shadow checks the count and PA replies **3 items**. Open the job card to see the Worker’s session or select **Trace** beside the reply to follow PA’s decisions.

![Pasa Club showing the request, job card and final answer from Pasa](assets/readme/club-en.png)

</details>

## Give Codex its first assignment

Sign in to Codex on the host. Start Pasa in a dedicated directory to keep your settings, jobs and memory between runs. Real model calls send context to the provider and use your account quota.

```sh
npm install --global pasa-cli
mkdir -p "$HOME/pasa-home"
cd "$HOME/pasa-home"
pasa --web
```

1. On Overview, select **Set up in chat**. Choose **Preview setup**, then **Add Reviewer**. Each suggestion fills a draft. Press **Enter** to send it.
2. Select **Try a first task**. Send the sample announcement claiming that 12 tickets on Monday and 8 on Tuesday add up to 25.
3. Once PA assigns a job number, you can keep chatting. Look for PA’s correction to **20 tickets**. Open the job card to check the Reviewer’s work.

Keep the terminal open, or [start Pasa at login](docs/en/Autostart.md). Stop it with **Ctrl+C** or use `pasa stop` from another terminal on the default port. Next time, run `pasa --web` from the same directory.

**Running on a cloud machine?** The console defaults to loopback. On a trusted private network, use `pasa --web --host 0.0.0.0 --password` and enter the password at the prompt. For public access, keep the port private and [configure an HTTPS reverse proxy](docs/en/Reference.md#remote-console).

## What to try next

| Ask Pasa or open the console | Where to look |
| --- | --- |
| “Check my latest changes for missing tests.” | First point the Reviewer at [your repository](docs/en/Workers.md#working-directories). Click its avatar to choose a [runtime, model and reasoning effort](docs/en/Runtimes.md). |
| “Have Shadow summarize active jobs at 9 every weekday morning.” Then “Move it to 9:30.” | Check the saved rule in [Tasks](docs/en/Schedules.md). |
| “When GitHub Actions fails, tell me what to check first.” | Create a [Webhook](docs/en/Webhooks.md) in chat or **Tasks → Webhook**. Connect GitHub using the URL and secret. Allow a read-only Worker to check your troubleshooting guide if needed. |
| “Add an editor who checks facts and keeps my tone.” | Open the new Worker in [Pasa Club](docs/en/Workers.md). Each Worker has its own instructions, sessions and memory. |
| “When you review memory tonight, keep the open decisions from today.” | Read the [Markdown files](docs/en/Daily-Memory.md) or run **Settings → Memory review → Review now**. |
| Keep using your coding agent directly in a terminal. | Enable [local observation](docs/en/Hooks.md) for that runtime to see new sessions and traces across repositories. Read-only, off by default. |
| “Ask the code reviewer on my dev machine to check the test command.” | On the dev machine, put the command in the project’s `mesh/testing.md` and [share the reviewer](docs/en/Mesh.md#delegate-to-specific-workers) in **Mesh**. Select it in Pasa Club or ask your PA by name. The reply returns to this chat. |

### Connect your devices or offer team expertise

[Mesh](docs/en/Mesh.md) lets you set **consultation**, **task delegation** and **outbound replies** separately for each direction. A product team can ask a specialist a question and request changes under a separate rule. The receiving PA can answer directly or ask an authorized Worker to check. Later, the owner can ask “Who asked you for advice today?”

A read-only specialist can search its own published note and project `mesh/` folder. [Outbound replies](docs/en/Mesh.md#what-can-leave-this-instance) default to owner review for every answer. For your own devices, choose **Reply directly**. Even when you approve incoming work, PA sends the shareable result without a second review. Choose **PA decides** to let PA apply your sharing rules.

To review work and proposed replies from IM, [bind the owner’s private chat](docs/en/Mesh.md#review-in-im) under **Mesh → Node settings → Approval chat**, then send `/mesh`.

Pair your own devices once and delegate until you revoke access. Connect over a LAN, Tailscale or a [self-hosted hub](docs/en/Mesh.md#self-hosted-hub). [Try three nodes on one computer](docs/en/Mesh.md#try-three-nodes-on-one-computer).

### Chat from your phone

[Connect WeChat, Telegram, Feishu or Lark](docs/en/IM.md) under **Settings → Channels**. Each connection pairs one bot with one private text chat. You can connect several bots on the same platform. WeChat and Telegram use polling. Feishu and Lark need a public HTTPS message callback. Keep the admin console private.

By default, connected chats share PA, jobs and memory. Use shared context only with people you trust. [Independent connections](docs/en/Workspaces.md) keep separate conversations, jobs and memory. The local administrator can still see their messages and Workers may share directories. [Channel tests](docs/en/IM.md#verification-scope) use simulated platforms. Live account verification is still pending.

## Operating principles

**Only PA assigns work and delivers the answer.** It can reply immediately, ask Shadow to verify a detail or send a job to a Worker. Ordinary messages and scheduled requests also reach Shadow, which watches progress and reviews results. The Worker’s report and Shadow’s advice return to PA separately. PA decides whether the goal was met, what needs another pass and what to tell you.

[Execution traces](docs/en/Execution-Trace.md) connect the original message, assignment, review and delivery. Open the Worker’s trace for its tool calls and the details its runtime provides. [Debug mode](docs/en/Debug.md) optionally records full turn inputs and outputs locally for seven days.

## State and recovery

- The Codex sandbox is read-only by default. On the machine hosting a Worker, you can [allow that Codex Worker to edit its workspace and run tests](docs/en/Workers.md#codex-workspace-writes). Pasa manages its own local files separately.
- Jobs and delivery receipts persist in `.pasa/pasa.sqlite`. Pasa stores job content in plain text. The console’s latest 300 chat messages live in memory and clear on exit.
- On restart, queued work continues. Previously running jobs become `interrupted`. Inspect `/show j1` before using `/resume j1` with your job ID. Without a resumable session, recovery starts from the original goal.
- [Recovery details](docs/en/Reference.md#state-and-recovery) · [Offline installation](docs/en/Reference.md#offline-installation) · [Updates](docs/en/Updates.md)

## Write a plugin

From a source checkout, run `npm ci` and `npm run web -- --demo`. Built-in and third-party plugins use the same contract. The [plugin tutorial](docs/en/Plugins.md) starts with two small plugins that count turns and shut down in reverse order. You can also [add a language pack](docs/en/Languages.md) without rebuilding Pasa.

<details>
<summary>How runtime plugins pass actions to Pasa</summary>

### PA reply protocol v2

The default protocol accepts jobs, a Shadow request or a management action in PA’s trusted final reply. Plain chat needs only text. [See a continuation example](docs/en/Reference.md#pa-reply-protocol-v2).

### PA reply protocol v1

Legacy integrations can submit a batch of keyed goals. The host validates the entire batch before queuing it. [See the v1 format](docs/en/Reference.md#pa-reply-protocol-v1).

</details>

[Setup in chat](docs/en/Setup.md) · [Commands](docs/en/Reference.md#chat-commands) · [Product principles](docs/en/Product-Principles.md) · [Roadmap](docs/en/Roadmap.md) · [Release checks](docs/en/Release.md) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
