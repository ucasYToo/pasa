# Set up background Workers

[简体中文](../Workers.md) · **English**

You can chat with the primary agent (PA) on one model while a Worker uses another model in a project directory. Pasa records the Worker and any one-off runtime choice when it queues the job. You can keep talking to PA while it runs.

## Pasa Club

Run `npm run web -- examples/team-en.json` and open [Pasa Club](http://127.0.0.1:4173/#workers). PA receives requests and delivers results on the originating channel. PA and Shadow stay at the top of the list, with sessions grouped by Worker below. Local Workers can continue an existing session. Agents paired through [Mesh](Mesh.md#delegate-to-specific-workers) appear in a separate group below local members. Select a remote PA or Worker and send your goal to your own PA. New requests are unavailable offline or after revocation. The peer returns status and only the results cleared for sharing.

On the receiving side, open the primary PA’s chat in Pasa Club to see requests and their status. Follow links to Mesh or to a local Worker session. Summaries survive restart. These incoming records do not send IM notifications. If PA delegates, the Worker starts a fresh session. The receiver controls the working directory, runtime, tool permissions and [outbound replies](Mesh.md#what-can-leave-this-instance).

1. **Find a member or session.** Select a name to open the latest session or use the arrow to expand the list. Each member shows five recent sessions at first. Show more adds five at a time. When you open an older session, it keeps a place in the list. Search covers all loaded sessions. Press Enter to search messages and traces too. You can filter for unread results. On a phone, choose a member first and use the upper-left arrow to return. Each pulsing green dot represents one running job. Queued jobs count separately. The badge counts finished results this browser hasn't shown you, including failures and cancellations. A result becomes read when it scrolls into view in chat. Opening its trace leaves it unread. The browser stores only read markers for this feature.
2. **Delegate work.** Describe the goal in a new session. Press Enter to send or Shift+Enter for a new line. The request goes to the same primary conversation. PA may ask a question first. Once PA delegates, the session starts with PA's avatar and a job card, followed by the Worker's activity and PA's report. You can inspect the raw Worker reply in the console. PA speaks to you in the main chat and IM.
3. **Continue or start fresh.** Check the plan below the composer. When it indicates PA can continue, your next instruction references the original job number and reuses its session. Select New session for independent work. A temporary runtime switch also starts a separate session, leaving the original session and member defaults intact. Install and sign in to that runtime locally first. The composer indicates when it would start fresh because the previous session can't be resumed, the configuration no longer matches, or work is still running. For [public web search](#public-web-search), a follow-up carries the last public question and result into a fresh search. The temporary search session itself can't be resumed or switched to another runtime.
4. **Inspect a trace.** Chat and trace show the same session. Select a colored input, model or tool marker to jump to a step. Search by job number, tool name or text. Expand a step for duration, state and related IDs. Usage totals include only figures the Worker reported. Technical events let you follow the request across roles.
5. **Configure members.** In the sidebar, click the avatar of Pasa, Shadow or a Worker to pick any combination of [three cats and nine themes](Crew-Art.md) for that member. The artwork loads locally and avatar changes take effect on save. You can also click a Worker's avatar in chat to edit its responsibilities, startup prompt, runtime, directory, timeout and default assignment. Select **+** to create a member or pick a template under **Manage team**. Reload when prompted. The current instance keeps the conversation list across settings reloads. After a process restart, Club can rebuild job sessions from stored jobs, outputs and PA reports. Keep the same member ID, compatible runtime and original session directory available for resumption.
6. **Manage memory.** Edit long-term material under Memory files. Daily notes show final replies from successful jobs in the current shift. Change the default 03:00 local handoff under [Settings → Memory review](http://127.0.0.1:4173/#recall). Select a job number to return to its session. In a new session, ask PA to include `Check j7` in the goal. For keyword lookup the current parser recognizes the literal prefix in `回顾笔记 book club`. See [role knowledge and retrieval scope](Daily-Memory.md).
7. **Read Shadow's conversation.** Open [Shadow](http://127.0.0.1:4173/#shadow-agent) to inspect inputs and replies. Collapse copies or show just the turns Shadow processed. Each entry indicates its source, such as a user message, PA consultation, job start, result review, heartbeat or handoff. Markers distinguish quiet replies, important alerts, notes, failures and interruptions. This view is read-only. Open the trace beside a message to inspect the call, or use the activity view for statistics. The service keeps the latest 300 processed turns in memory. After restarting, it can reconstruct reviews backed by job records and trace evidence of a call.
8. **Debug a turn.** Enable [debug mode](Debug.md) in instance settings. Expand a PA, Shadow or Worker turn in its trace to inspect the system instructions, actual input and final output. Recording stays on across restarts. Each turn expires seven days after it began.

You can rename the **built-in general assistant**, change its avatar and edit its responsibilities. You can't remove it or change its member ID. To switch the default Worker, click another Worker's avatar, select **Default** and save. The general assistant stays on the team.

Club uses the existing Web messages, jobs and traces. It groups sessions by member and explicit `continueFrom` links. Separate jobs delegated in one request appear separately. Pending requests and clarifications without a job exist only in the running service's message history. Removed members' jobs remain read-only. Club groups manually started [local sessions](Local-Task-Collection.md) by runtime. You can also open them from **Tasks → Run history**.

### Routing and concurrency

```text
/job --worker writer --new Write an invitation to our book club
/job --worker writer --continue j1 Cut it to two sentences
/job --worker writer --runtime codex --new Write a second invitation in French
```

These options constrain jobs PA chooses to create. Replace `j1` with a job that can be continued. Add `--key` for idempotency. If the goal starts with `--`, put a separate `--` before it. Reusing a key requires the same goal, member, session, working directory and temporary runtime. Plain chat needs no flags.

The built-in `executor-workers` runs up to three independent sessions concurrently across the instance. Additional work in one runtime session waits in order. PA decides and commits jobs one request at a time. Jobs may finish out of order. A runtime disconnect interrupts only the affected job. Third-party executors run serially by default. Concurrency requires storage that can interrupt individual jobs.

In **Settings → Workspace & runtime**, choose the primary runtime and workspace. Members can inherit those defaults. A Worker's instructions in Club map to `workers[].instructions`. Start with when PA should choose the Worker, then describe its method and expected deliverables. Save and reload to apply the full text to future work. Completed jobs stay unchanged.

You can also say “Create a Worker called Monthly editor to proofread our newsletter and list suggested changes.” A member created through chat inherits PA's runtime and gets its own default subdirectory. Updating an existing member's responsibilities preserves its execution environment.

Use the delegation button in **Tasks** and choose a member, or send PA a `/job` request via IM, Web or CLI. In the three-runtime template, `/job --worker writer Edit this paragraph` targets Claude Code and `/job --worker code Review this function` targets Codex. PA decides whether to delegate. A job runs only after PA's final response declares it, validation succeeds and the host commits it. PA summarizes the result on the original channel.

The CLI and Web hosts map legacy `executor-local` templates to one default member that inherits PA's runtime. Direct Kernel users can still enable `executor-local` on its own. A locally saved Worker list takes precedence over the template. The host routes by `workerId`. To choose a Worker, PA sees each member's ID, name, declared capabilities and the first 300 characters of its instructions.

## Public web search

The [team template](../../examples/team-en.json) includes a dedicated `web` Worker for time-sensitive public information. Ask “Will it rain in Hangzhou today?” PA prefers a member with `web.search`. To name it explicitly, use `/job --worker web Find today's temperature in Hangzhou with a source and observation time`. A saved local roster still takes precedence over the template.

Only members configured with `"runtime": "codex", "webSearch": true, "cwd": ""` can use this capability. Each job starts its own temporary Codex app-server, empty working directory and read-only ephemeral session. A temporary link reuses the local file-based Codex login. Native live search is enabled. Shell access, plugins and the local workspace are disabled. Pasa skips Worker memory injection. Use a compatible Codex version and a valid login.

Select a follow-up in Club or send `/job --worker web --continue j1 What about tomorrow?`. PA decides whether to dispatch. With a successful query and search record for the same member, a new temporary session can use the prior public question, reply and timestamp to check again. Codex receives the goal and the search service receives the query. Provide only public material. Keep credentials out of goals and instructions.

When an ordinary Worker cannot get the required public data, Shadow checks for a capability gap. If the original request allows web access, the session is still valid and another suitable member exists, PA can reassign the work once within the same trace. Otherwise PA explains which facts are missing. The original Worker gains no extra permissions.

## Try it offline

Save this as `workers.json` at the repository root. Both runtimes are local test doubles. No login is required.

```json
{
  "schemaVersion": 1,
  "plugins": [
    { "id": "assistant" },
    { "id": "core" },
    { "id": "store-sqlite", "config": { "path": ".pasa/workers.sqlite" } },
    { "id": "runtime-fake-stream" },
    {
      "id": "executor-workers",
      "config": {
        "defaultWorker": "default",
        "workers": [
          {
            "id": "default", "name": "General assistant", "runtime": "inherit",
            "cwd": "", "instructions": "", "timeoutMs": 0
          },
          {
            "id": "review", "name": "Reviewer", "runtime": "fake-echo",
            "cwd": "", "instructions": "", "timeoutMs": 30000
          }
        ]
      }
    }
  ]
}
```

Run `npm start -- workers.json`, then enter these requests in the CLI.

```text
/job --worker review --key named-1 read report
/job default task
```

On a fresh database, `/show j1` and `/show j2` show the raw replies `echo: read report` and `stream: DEFAULT TASK`. The offline plugins cannot draw real conclusions, so PA reports that it couldn't verify the result. Check the Worker runtime with `/trace j1`. Repeating the same key, goal and Worker returns the existing job. Use a fresh key when changing the goal or member.

## Connect a real model

Replace `executor-local` with `executor-workers` in your current configuration and keep PA's runtime plugin. Replace the `review` entry above with this example. Create the directory and [sign in to Claude Code](Runtimes.md) first.

```json
{
  "id": "review", "name": "Reviewer", "runtime": "claude",
  "cwd": "./reports", "instructions": "Check figures against the files here. Cite evidence and flag uncertainty.",
  "timeoutMs": 120000
}
```

| Field | Meaning |
| --- | --- |
| `id` | Stable unique identifier using ASCII letters, digits, periods, underscores or hyphens. Pass this to `--worker`. |
| `name` | Nonempty display name. |
| `runtime` | `inherit`, `codex`, `claude`, `deepseek`, `fake-stream` or `fake-echo`. |
| `cwd` | An empty string selects `workers/<member ID>` under PA's directory. You can use an existing directory independently of runtime inheritance. Leave empty for web search. |
| `workspaceWrite` | Off by default. Only regular Workers explicitly set to `"runtime": "codex"` can enable this with `true`. See [Codex workspace writes](#codex-workspace-writes). |
| `instructions` | Optional instructions. Simulated runtimes demonstrate routing and output without interpreting them. |
| `timeoutMs` | Integer from 0 to 2147483647 milliseconds, measured from execution start including first launch. Zero disables the limit. A timeout fails that job while others continue. |
| `defaultWorker` | Member ID to use when no member is specified. It must exist in `workers`. |

A real PA can select a member via `jobs[].workerId` in its final response. The Worker receives its full instructions. The runtime controls access to its directory. Keep secrets out of instructions and check whether you can share the task with a new provider before switching.

Open the member's **Memory → Memory files**. Once saved, its current nonempty resident memory documents accompany each execution. The original goal and idempotency key stay unchanged. Pasa matches memory by member ID, so reusing an ID also reuses the member's saved memory. See [memory and recovery](M2.md#memory-and-local-api).

## Codex workspace writes

Keep the default read-only sandbox for code reviews and configuration checks. To let a Worker edit code and produce test artifacts in a project, use the machine that hosts the Worker.

1. In **Pasa Club**, select the local Worker's avatar and open **Settings**. Choose **Codex** explicitly for a regular Worker. The option is unavailable when inheriting PA's runtime or using public web search.
2. Check the working directory. Below it, enable **Allow Codex to write to the workspace and run tests**. Save and reload if prompted. The Worker can now edit files in the workspace and run project tests. Use a trusted project because test scripts execute code too.
3. For [cross-node work](Mesh.md#delegate-to-specific-workers), check the **Write** badge before creating the invitation. Changing write access in either direction requires pairing again. Peers cannot turn it on through a task request.

Pasa requests the Codex `workspace-write` sandbox for this Worker with network access disabled for sandboxed commands. Prepare test dependencies in advance. Start a new session after changing write access. Temporary switches to other runtimes do not carry over the Codex write setting. PA, Shadow, other Workers and public web search keep their existing permissions.

**Mesh checks each launch separately.** Even a Worker with write access can only use `readOnly` for an approved consultation. Writes require an authorized dispatch, an explicit `full` request by the receiving PA and a Worker and runtime that already permit writes. See [Mesh launch permissions](Mesh.md#permission-for-each-launch).

## Worker startup files

After creating a regular Worker or reloading settings, open Pasa Club → Worker → Memory and copy the agent folder path. The default is `.pasa/agents/workers/<member ID>/`. A member keeps this folder across projects and temporary runtime changes.

- `CLAUDE.md` and `AGENTS.md` explain the assignment, scope, resumption, verification and reporting to PA. The startup prompt in member settings supplies the actual specialty.
- Add personal preferences below `<!-- pasa:user -->` in `SOUL.md`. The host reads the selected entry and preferences at execution time. It supplies `memory/core.md` and other resident files once with the assignment.
- Regular Workers participate in [manual and scheduled reviews](Daily-Memory.md) by default. To exclude a Worker, select it in **Pasa Club**, open **Settings** and clear **Include in memory reviews**. You can also ask PA to do this for one Worker. Existing memory stays in place, and jobs and daily notes continue as usual. Public web search Workers always skip review.
- Shadow uses separate temporary sessions to review each participating member’s work across sessions. It updates the daily block in `memory/core.md`, plus `memory/notes/facts.md` and `memory/notes/todos.md`. Pasa archives each successful job’s final reply once per shift start date and job number, splitting long replies into parts. Include `成员记忆 notes/facts.md` or `成员记忆 raw/2027-01-05/j7.md` in the goal to read a specific file. Startup skips topic notes and raw archives by default. Native skill folders contain `pasa-memory`.
- The default project at `workers/<member ID>/` includes short guides in `PASA.md`, `CLAUDE.md` and `AGENTS.md`. They link to the role files within the same workspace. Personal preferences and memory stay in the agent folder. Custom repositories receive no such entries. Existing files are preserved. Public web search uses an isolated temporary session without member files.

## Working directories

Choose PA's directory under **Settings → Workspace & runtime**. To set a Worker's default, click its avatar or open Settings in Pasa Club. Save and reload when prompted. For a one-off project, select the Worker and **New session**. Click the folder next to the runtime below the composer. Pick an existing repository or choose **New folder**, enter a single folder name and click **Create & open**, then **Use this folder**. Creation happens immediately and leaves existing files and directories untouched. Click × before sending to clear your selection. The choice applies to this session alone, without reloading or changing the member's settings.

For example, ask the same developer to work in `/srv/web` in one session and `/srv/api` in another. PA decides whether to delegate each request. The host carries the path with the assignment without relying on the model to repeat it. Each session returns to its own directory after restart. Search the Club sidebar by repository name or check the path in the execution record.

Every picker browses and creates folders on the machine running Pasa. Type an absolute path, use `~/` for the service account's home, or enter a path relative to the directory where Pasa started. The console listens on loopback. For a remote development host you can forward the same port over SSH.

- If PA uses `/srv/pasa`, Shadow shares it and `writer` defaults to `/srv/pasa/workers/writer`. Pasa prepares the default subdirectory and the runtime's memory skill. Automatic creation leaves a conflicting file or symlink untouched.
- A new session follows changes to PA's directory when the Worker uses the default. A custom project directory must exist and survives runtime switches. Restore the default to follow PA again. Web search always uses a separate temporary directory.
- Pasa stores the resolved directory with the job. Continuing a session keeps its original directory even after the member's default changes. If that directory is missing, the operation reports an error. Restore it to continue there, or start a new session in another directory.
- Changing directories leaves files, the job and memory stores and file-watch scopes in place. Resumable sessions from older versions still need to match the original recorded environment. New sessions use the current rules. The directory sets the starting point of the process or session. The runtime governs file access.

## Recovery and diagnostics

- “Continue job 3” is a new assignment. PA sets `continueFrom: 3` on a new numbered job. Resumption requires a successful job, the same Worker, a resumable session and a matching execution environment.
- `/resume j3` resumes the interrupted job itself. Redelivering a stored report never runs the Worker again.
- `inherit` shares PA's runtime service while keeping separate job sessions. Other members start a separate Kernel on first use and reuse it later. The child Kernel forwards model and tool events to the main Kernel on the original trace.
- Changing the default Worker after enqueueing leaves assigned jobs intact. For bound sessions Pasa checks member ID, runtime and directory before resuming. If the member is missing or the environment no longer matches, the job stays interrupted. Restore the configuration and try `/resume j1` again. Keep the original account and runtime session history.
- M1 jobs have no member ID. Set the default Worker to `inherit` and keep the original PA runtime and directory to resume and rebind old sessions. Explicitly resuming a job without a recoverable session starts from its original goal.
- A local cross-runtime check used DeepSeek Harness as PA and Claude Code as a Worker in a selected directory. PA chose the correct member, which read back a synthetic file. The primary conversation, job and tool calls shared a trace. The trace table contained no file contents.
- Run the offline checks with `npm run build` and `node --test test/m2-workers.test.mjs test/worker-directory-store.test.mjs`.
