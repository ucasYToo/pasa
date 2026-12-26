# Pasa v0.1.0 release notes

[简体中文](../Release-Notes-0.1.0.md) · **English**

Give a task to your primary agent (PA) and keep chatting. PA assigns a Worker, gets a review from Shadow and brings the answer back to the original conversation. Follow the handoff in Pasa Club to see who took the job, what they did and how PA delivered the result.

[GitHub Release](https://github.com/ucasYToo/pasa/releases/tag/v0.1.0) · [MIT license](../../LICENSE) · [Third-party notices](../../THIRD-PARTY-NOTICES.txt)

## Try it offline in 3 to 5 minutes

Download [pasa-cli-0.1.0.tgz](https://github.com/ucasYToo/pasa/releases/download/v0.1.0/pasa-cli-0.1.0.tgz) from GitHub Releases. On macOS or Linux with Node.js 22.13+ and npm 10+, run these commands in the download folder to install offline in a separate trial directory.

```sh
trial="$(mktemp -d "$HOME/pasa-trial.XXXXXX")"
npm install --offline --ignore-scripts --global --prefix "$trial/npm" ./pasa-cli-0.1.0.tgz
cli="$trial/npm/bin/pasa"
"$cli" --version
"$cli" --demo
```

1. Check for version `0.1.0` and open the local URL printed in the terminal. The console starts in English. Choose **中文** in the header for Chinese.
2. Open **Pasa Club → Pasa → Chat** and send `/job Count items: tea, juice, water`. Expect PA to report **3 items**. Open the job card to inspect the Worker session and trace.
3. Press Ctrl+C in the terminal to stop. The simulated demo needs no login and discards its data on exit. Conversational setup and memory reviews require a real runtime.

## Run your first task with Codex

Sign in to Codex on the host. Real calls use your account quota. In the same terminal, create an empty directory for a persistent instance.

```sh
mkdir "$trial/instance"
cd "$trial/instance"
"$cli" --web --port 0
```

Open the new URL and select **Set up in chat** on Overview. Choose **Preview setup**, **Add Reviewer** and **Try a first task** in order. Read each draft and press Enter to send it. Expect no jobs before sending the sample and one afterwards. Follow PA’s assignment, the Worker’s checks and Shadow’s review. PA should correct the announcement’s total from 25 to **20**.

Say “Finish setup” and stop with Ctrl+C. Run `"$cli" --web --port 0` again in the same directory and open the newly printed URL. Check that the Worker and result remain and onboarding stays complete. Port `0` picks a free port and disables start at login for this trial. See [chat setup](Setup.md).

## More to explore

- Set reminders and Shadow heartbeats in [Tasks](Schedules.md). Choose a time and instructions for [memory review](Daily-Memory.md), or run it now. Manual reviews keep sessions and today’s notes intact.
- Inspect each agent’s Markdown memory and traces in Pasa Club. Optional [local observation](Hooks.md) covers multiple working directories using the same runtime configuration. It is read-only and off by default.
- The console binds to loopback by default. Keep it private. Real runtimes may send tasks and context to model providers. Connect only trusted chats. [Debug mode](Debug.md) is off by default. Enabling it keeps full turn inputs and outputs locally for seven days.

## Verification and feedback

Model selection, session resumption and trace detail vary across Codex, Claude Code and DeepSeek Harness. WeChat, Telegram, Feishu and Lark have simulated platform tests. Live messaging, start at login on each OS and online updates still need separate checks. See [runtimes](Runtimes.md), [messaging](IM.md) and the [release checklist](Release.md).

To build from source, run `npm ci` and `npm run pack:local` at the repository root. The archive appears under `.pasa/releases`. Installing build dependencies may require network access. Verify the build with `npm test` and `npm run check:release`.

When reporting issues, include the version, OS, runtime, steps, expected result and actual result. Remove personal paths, credentials and private messages. Keep full debug records private.
