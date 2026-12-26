# Execution traces for developers

[简体中文](../Execution-Trace.md) · **English**

Which message led to a reply or job? What context did the agent use? Where did the time go? What failed, and what resumed after a restart? A trace lets you follow the evidence from the original request through each step.

## Request traces in the main session

Open **Pasa Club → Pasa → Trace** to switch between request timelines, or follow a link from a conversation or job to `#sessions/<traceId>`. The timeline shows the user's message, PA's reply and actual dispatch, Worker reports, Shadow reviews, reassignment, and the final answer. Pasa joins entries using only host-issued IDs. Expand long reports and job goals, inspect the original and reassigned jobs separately, or open **Technical events** to examine model, tool, and delivery steps.

`shadow.observe` represents parallel observation. `shadow.review` checks execution results, `job.report` records PA preparing its answer, and `retry` links to a new dispatch. **Pasa Club → Shadow** shows the current process's message sync counts and observation notes, plus past reviews and calls from the job database and technical events. Observation notes may be empty. Applying settings in the same process preserves conversations and counts when the primary account and job database stay the same. After a restart, Shadow chat reconstructs past statuses by pairing observations with actual runtime turns. With debugging enabled, you can also replay retained observation text.

The local UI links in-memory conversations and SQLite job records to events. The technical event table contains no message bodies. Job goals, Worker output, saved reviews, and PA reports remain available after a restart. If an original message has expired, the UI marks it as missing. Metadata cannot reconstruct chat text or hidden reasoning.

## Shared contract and local replay

The [trace contract](../../packages/types/src/trace.ts) uses `pasa.execution.trace` v1. PA creates a root span for the user's input. All new jobs dispatched in one final reply share the main turn's `traceId`. Each job has separate dispatch and execution spans. The Worker, recovery attempts, and delivery use that job's trace. A later independent input starts a new trace, which you can link by the main session ID.

| Fields | Meaning |
| --- | --- |
| `traceId`, `spanId`, `parentSpanId` | A request, a step, and its parent. Asynchronous work can continue after the parent ends |
| `id`, `causationId` | This event and its immediate cause. A step's end event points to its start event |
| `sequence`, `occurredAt`, `durationMs` | Monotonic cursor within this database, Unix time in milliseconds, and step duration. Duration is `null` if an unexpected exit makes it impossible to establish |
| `sessionId`, `jobId` | Logical main session ID or runtime session ID, plus an optional job ID. A Worker session may not exist yet when a job is queued |
| `actor`, `runtime`, `plugin` | Initiating role, runtime, and plugin recording the step. An unreported runtime is `null` |
| `operation`, `phase` | Operation and phase, such as started, completed, failed, cancelled, or interrupted. A single observation from a source uses `observed` |

Local traces cover messages, context preparation, management actions, dispatch, execution attempts, runtime turns, cancellation, recovery, and delivery. A runtime turn may include several model calls. Its duration reflects only what Pasa observed. For queue time, compare the end of dispatch with the start of execution.

Use `/trace j1` in the CLI for a job or `/trace` for recent traces. Indentation shows parent-child relationships. Arrows point to causes in the same view. Plugins subscribe with `ctx.on(traceEvent, handler)` and replay history with `ctx.get(traceStoreKey).list({ after, traceId })`. A plugin reading history must declare a dependency on `pasa.trace.store`. Subscribe first and buffer live events, then fetch history after the cursor, deduplicate by event ID, and sort by sequence. Filtered sequences may have gaps.

A `manage` step points to the main runtime turn that requested the action and stores only phase and correlation data. Scheduled Shadow summaries start a `shadow.wake` root span linking the optional `runtime.turn` and actual `delivery`. With no active jobs, the model step is skipped. Custom verification advice comes from a separate Shadow turn. PA's subsequent decision stays on the original message trace.

### Observing local sessions

[Local task collection](Local-Task-Collection.md) registers [hooks](Hooks.md) per runtime. After registration checks, origin resolution and deduplication, the aggregation plugin produces one `observed` trace record per accepted event. The activity view uses the same state. Shadow wake-up batches point back to their source events through `changes[].trace`.

The first trusted event in an external session instance starts the trace. Later events use it as their parent and link to the preceding observation with `causationId`. Confirmed Worker events join the original job trace. When a matching runtime turn is available, it becomes the parent of the first observation. Publication waits while the origin is unknown.

The trace distinguishes `session.start`, `session.end`, `turn.start`, `turn.stop`, and `session.state`. Ending a turn and ending the session produce separate records. For observations, `durationMs` is `null`. Local recording time and database insertion order appear as `occurredAt` and `sequence`. The collector supplies the activity's update time and source cursor. The default trace table keeps the runtime and session ID but omits machine names, workspace paths, summaries, instructions, and source code.

### What has been verified

- Follow a single PA request through dispatch, Worker turns, and delivery via parent spans. Switching fake runtimes leaves history readable and new runs use the same contract.
- The same idempotency key preserves job and trace identity. Failure, cancellation, runtime disconnection, process termination, explicit recovery, and redelivery produce distinguishable steps. Resuming after interruption creates a new execution span.
- The default trace stores metadata in fixed columns. Tests use marker strings to check that messages, memory, job bodies, raw exceptions, and extra fields stay out. For persistence of jobs and memory, see [State and recovery](../../README.md#state-and-recovery).
- Automated tests cover [replay across runtimes](../../test/trace.test.mjs), [jobs and delivery](../../test/assistant.test.mjs), [CLI process recovery](../../test/cli.test.mjs), and [SQLite cursors](../../test/store.test.mjs).
- [Observation tests](../../test/activity.test.mjs) check that live traces, stored replay, and session events refer to the same record. Workers retain the job trace. External session starts and ends can each be traced to their corresponding wake-up signals.

## Inspect a run in the Web console

Run `npm run web` and open a trace from Pasa Club or Tasks.

| View | What you can inspect |
| --- | --- |
| PA `#pa/trace` | Foreground messages in the current main session and related steps when its ID is available. Check the queue, interrupt the turn, or start a new session |
| Shadow `#shadow-agent/trace` | Recent checks and traces with Shadow events. Adjust policy under **Shadow → Settings → Patrol policy** |
| Tasks `#tasks` | Configure Shadow heartbeats, inspect the latest patrol snapshot, or follow a run to its trace |
| Trace search `#traces` | Global search including older sessions and `/job` requests. Combine filters for trace, session, job, and runtime |

Click an event to inspect its parent, cause, and duration. A Worker session or job filter may hide parent steps. Click the trace ID to see the full chain. The call tree uses the events currently in view. Load earlier events if needed. Server-sent events (SSE) only signal a refresh. The page fetches changes by `sequence`. Drag the cursor or click **Replay** to step through events in order. Click **Live** to return to the latest position. SQLite history remains searchable after restarts.

- `shadow.lookup` marks a short check. PA decides whether to dispatch in its next turn in the original session. Dispatch and the answer stay on the original trace. `shadow.wake` links external sessions. `shadow.research` marks a change to a long-term goal. For important results, PA's delivery follows the research trace.
- When a runtime reports a tool's lifecycle, the trace records the start, end, and status of `tool`. It excludes arguments, result bodies, and raw tool identifiers. Model usage appears as `model` observations. Codex supplies `tokenUsage.last`, Claude Code supplies turn statistics in `result`, and DeepSeek Harness supplies usage in `assistant/message`. Pasa keeps only provider-reported input, output, cache-read tokens, and USD amounts. Providers may measure different scopes. Observation counts cannot establish the number or duration of model calls.
- To inspect system instructions, formatted input, and final output, enable [Debug mode](Debug.md) in instance settings and expand the turn in the relevant role's trace. The switch persists with the instance. Debug bodies are fetched separately by `traceId` and `spanId` and retained for seven days. The default trace table excludes tool arguments, context, request and response bodies, internal reasoning, and raw errors. Application data and model service histories have their own retention rules.

## Overview metrics

**Overview** uses calendar days in the browser's local time. The last seven days include today. The [page calculations](../../packages/channel-web/public/admin.js) use loaded traces and the job database, independently of the 300-message display limit.

- **Conversation turns** are assigned to the day the foreground `message` started. Each `traceId` counts once, including `/job` handled by PA. Legacy direct dispatches and later decisions on the same request are excluded. A turn that started counts even if it was interrupted.
- **Median duration** uses foreground messages completed today with a reported duration, counting each span once. The duration beside a chat reply runs from host processing to reply readiness. It may include queue time and excludes platform delivery and reading time.
- **Created and succeeded** group jobs by creation date. Today's success count includes only jobs created today with current status `succeeded`. Observed local sessions are excluded.
- **Active jobs** show observed local sessions separately. Elapsed time starts with the latest execution attempt or local turn. Tool counts include only received `tool` start events. An absent count does not imply zero calls.
- **Reported cost** adds today's reported USD amounts from `model` events separately for PA and Workers. Coverage may be incomplete. Pasa never estimates missing amounts and shows **Not recorded** when no provider reports a cost. Check your provider's bill for actual charges.

## Session timeline

The main session shows only PA's own steps and the inputs PA received. Expand a dispatch row to inspect the Worker trace. Shadow has a separate runtime session. Scheduled inputs, Shadow alerts, and quiet replies remain reviewable locally. For a quick review, read what the user asked, how PA replied, who received the work, and what came back. Then expand model timings and reported usage. The process keeps up to 100 recent scheduled inputs and alerts for live correlation and clears them on session changes. Technical traces cannot reconstruct message text after a process restart.

## Future acceptance criteria

1. **Standalone observation plugin.** The current UI ships with the local Web console. Verify that an independent observation plugin preserves order and correlations during long runs, catch-up after disconnects, filtering, and historical replay.
2. **Cross-role and cross-agent work.** Carry trace context through PA, Shadow, Workers, and agent-to-agent dispatch. Keep the source and a separate span at each handoff. Show start and end times for each parallel step. Optional approval plugins emit their own events. Follow one request through each branch to the execution result and notification, preserving earlier attempts on failure or retry.
3. **Runtime observation.** Integrate model calls, tool calls, and results as each adapter exposes them. Record actual provider-reported input, output, cache tokens, and cost with source, currency, and measurement scope. Label missing values as unknown and distinguish per-turn totals from per-call values to avoid double counting. Exclude hidden reasoning.
4. **Authorized detail capture.** Expose minimal metadata by default. Detailed requests, responses, tool arguments, results, and context actually supplied require explicit opt-in by source, field, session, and time window. Redact before writing, check viewing and export access separately, clear expired data automatically, and stop collecting immediately on revocation. Test unauthorized requests, secret fields, expiry, and export limits. Plugins may display only authorized context that was actually used and must mark unavailable details as unknown.
