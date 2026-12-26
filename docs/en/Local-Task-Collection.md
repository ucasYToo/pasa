# Local task collection

[简体中文](../Local-Task-Collection.md) · **English**

Turn on Claude Code, Codex or DeepSeek Harness (DSH) in **Settings → Local observation**, then use the tool as usual in any repository. Each switch covers all working directories that share the same user configuration. For an older single-folder registration, select **Observe all folders** to expand coverage. See [registration, removal and tested versions](Hooks.md).

## View a session

In **Pasa Club → Local sessions**, expand a runtime. Each group shows the five most recent sessions by default. Show more or search by runtime, folder or session ID. Select a session for two read-only views.

- **Chat** shows submitted user text and the final reply for each turn. Missing text is marked explicitly. Continue the conversation, approve actions or interrupt work in the original tool.
- **Trace** shows the session, turn, model and tool events received in chronological order. Expand a step to see its event name, time, associated `traceId` and available details. Tool names, model names and input, output and cached token counts depend on the runtime. Pasa leaves missing values unknown.

Check activity status in **Tasks** or with `/activity` in the CLI. The task service manages jobs assigned by PA. Local sessions have origin `external` and access `observe`. They receive no Worker job ID.

## Data and retention

**Turning on observation lets Pasa save that runtime’s prompts and final replies locally**, independently of debug mode. Each session keeps its actual working directory so you can find it by project. The capture script skips unrelated activity and never scans historical session files or source code. Events missed while Pasa is offline are not backfilled.

| Data | Contents and visibility |
| --- | --- |
| [Local session journal](../../packages/store-sqlite/src/local.ts) | Local SQLite stores session IDs, working directories, status, timestamps, prompts, final replies and step metadata. Each record expires after 7 days. Pasa cleans up expired records on startup and periodically while running |
| [General execution trace](Execution-Trace.md) | Existing retention rules apply. Entries can include session IDs, runtimes, timestamps, causal links, tool names and usage. The observer keeps conversation text out of this trace |
| PA and Shadow | Activity sharing with models starts off. Opting in shares only the status information described below |

Turning off a runtime stops its listener, removes this instance's registration and immediately hides its sessions. **Disabling observation keeps unexpired records.** Turn the runtime back on with the same database to see the remaining records from the last 7 days. The general technical trace keeps its existing retention policy.

The [capture script](../../packages/observer-hooks/src/native-capture.ts) extracts selected fields and truncates long text. It skips tool arguments, tool result bodies, full model requests and hidden reasoning. Prompts and final replies can themselves contain code, private data or credentials. Pasa masks common credential formats before writing them, but some sensitive data can pass through. Restrict access to the local console and database.

## Activity and Shadow

Open **Pasa Club → Shadow → Settings → Patrol policy**, enable **Share local activity with PA** and apply the change, or set `config.shareActivity: true` on `assistant`. PA and Shadow can receive the runtime, status and update time of the ten most recent authorized external sessions. Heartbeats can see a count of running local sessions and up to ten runtime and update-time pairs. This context excludes session IDs, paths, conversation text and tool arguments.

The [Shadow trigger plugin](../../packages/core/src/shadow-triggers.ts) batches confirmed external session starts and ends. Each boundary triggers at most once per launch instance. Events within 100 ms form a batch, with at least one second between batches. With sharing and reactive Shadow enabled on a real runtime, Shadow can receive the runtime and boundary type and decide whether to alert PA. A wake-up alone sends no user notification.

## Plugin and status semantics

The [observation contract](../../packages/types/src/observation.ts) supplies one event stream for traces, activity and Shadow. The [aggregation plugin](../../packages/core/src/activity.ts) identifies sessions by `(runtime, machine, sessionId)`. The local machine ID is `local`. Each launch gets an `instanceId`. The plugin uses `eventId` and `sequence` to deduplicate events and reject stale updates.

- Native capture skips managed processes marked `PASA_MANAGED=1` and identifiable subagents. The aggregator buffers events with `unknown` origin until the source is confirmed. Worker events join the original job trace once matched.
- `SessionStart` means waiting for input. User submission, model and tool events indicate running work. `Stop` and `Interrupt` end a turn and return to waiting for input. `StopFailure` marks a turn error. Only `SessionEnd` ends the session.
- Status reflects the last event received. It can lag if a tool exits without sending an end event. When Pasa restarts, sessions previously running or waiting for input show **Unknown** until another event arrives.

Run the following tests from the repository root for aggregation, triggers and Club views. See [Hooks](Hooks.md) for optional real CLI checks.

```sh
npm run build
node --test test/activity.test.mjs test/shadow-triggers.test.mjs test/club-local.test.mjs
```
