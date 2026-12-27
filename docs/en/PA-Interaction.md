# Low-latency PA interactions and suggested replies

[简体中文](../PA-Interaction.md) · **English**

**M2 implementation and future acceptance criteria**

The first reply should tell the user what PA understood and what it will do next. Users have reported waiting about 30 seconds in some cases when the first turn used tools before replying and dispatching work. This observation informs the test scenarios. Establish a latency baseline by measuring in the same environment.

Pasa supports [v1](../../README.md#pa-reply-protocol-v1) and [v2](../../README.md#pa-reply-protocol-v2). New requests default to v2. See the [M2 interaction tests](../../test/m2-shadow.test.mjs).

## Turn input boundaries

Plugins supply stable role instructions and the protocol through the runtime's instruction interface. The source, job numbers, available Workers, optional recipients, memory and delegation constraints are updated for each turn. PA sees the current roster on both incoming requests and follow-ups from Shadow. A newly created Worker is available without restarting PA. In this example, Lin asks via Web whether to take an umbrella tomorrow. The host reports that the latest job is 3 and numbering starts at 4.

```xml
<system-reminder>
【来自小林的Web消息】
当前最新任务编号：3，如需派发新任务，从 4 开始依次编号。
</system-reminder>
<user-message>明天要带伞吗？</user-message>
```

Scheduled and startup messages use the same reminder section with `scheduled-message` and `startup-message` bodies respectively. The host escapes `&`, `<`, and `>` once in dynamic text, so a closing tag in the body cannot end the actual message section. XML separates sections. The source, host, and runtime still control authorization. Internal events such as Shadow and Worker reports retain their own structure. Final actions continue to use v2.

## Who decides what happens next

**[Incoming Mesh requests](Mesh.md#permission-for-each-launch)** enter the receiving PA’s usual queue. The host supplies the source, request ID, type, authorization and Worker scope. A decision turn only allows, rejects or refers the request to the owner. After admission PA can answer directly or issue a single v2 assignment. The host checks the original request and permissions before launch and routes the result back. The sender cannot select other recipients, reuse a local session or issue management actions in the request body.

Only PA can start a Worker job. The [host](../../packages/core/src/assistant.ts) handles delivery and correlation. Each [role queue](../../packages/core/src/thread.ts) serializes its own turns. The [primary agent](../../packages/core/src/primary.ts) interprets its final reply and commits jobs. The [execution queue](../../packages/core/src/queue.ts) claims only committed work. [Shadow](../../packages/core/src/shadow.ts) provides evidence and advice. Restart recovery and delivery retries reuse the saved PA decision for the same job.

| Message | PA's turn | Shadow's role |
| --- | --- | --- |
| User request | Source and body | Receive a copy and prepare using recent conversation and active jobs |
| Scheduled task | Rule name, notification guidance, and task body | Receive a copy with the same source and prepare as for an ordinary request |
| PA needs verification | Acknowledge naturally and end the turn | Handle the question on Shadow's next turn and return evidence and advice |
| Shadow finishes verification | Queue the original question, evidence, and advice in the original session | Continue observing without dispatch authority |
| Worker starts | No interruption needed | Check the job and active list. Stay quiet in ordinary cases |
| Worker finishes | Job ID, goal, execution result, and Shadow review linked to the original request | Review independently before passing the result to PA. Mark a failed review as unknown |
| Heartbeat or late alert | Only an important change wakes PA to decide whether to follow up | Keep routine items for later reference |

Read the latest job number from storage when PA's turn begins. Never fill it in on queue entry. If the latest is 108, PA can answer directly or declare 109 and 110 together. The next turn sees 110 only after the entire batch commits. User requests, schedules, and dispatch after verification share this sequence. The host handles channel addresses, original messages, idempotency, and recovery. PA need not generate these fields.

Scheduled tasks and [Shadow heartbeats](Schedules.md) have different recipients. The prompt conveys notification guidance. A leading `[quiet]` in PA's answer determines whether this turn stays silent. Silence neither cancels actions nor carries over to subsequent user messages. A job report repeats the original schedule's notification guidance. PA uses `manage.op=dailyMemory` to adjust the handoff time or instructions. [Daily memory review](Daily-Memory.md) has its own settings and runs independently of schedules and heartbeats.

### Mesh message fields

The [host event](../../packages/core/src/mesh.ts) binds the node ID, name, `requestId` and `kind` in `mesh.source`. The local `mesh.policy` holds `consult`, `dispatch`, `reply` and the owner’s `rules`. `mesh.workers` lists the available Workers and their individual `maxPermission`. Repeating these fields in a message grants no access.

- `mesh.phase = assess` is for requests that need PA judgment. Apply the owner’s rules and return `{"decision":"allow"}`, `{"decision":"reject"}` or `{"decision":"owner"}`. No work starts in this turn.
- `mesh.phase = request` carries the host-confirmed `mesh.authorizedBy`, original `goal` and shareable `shared` material. PA can reply directly or submit one v2 job with the goal unchanged. The host reports permission errors in `dispatchError` so PA can switch to an allowed read-only check or explain the limitation.
- `mesh.policy.reply` governs [outbound replies](Mesh.md#what-can-leave-this-instance) independently. `allow` sends permitted answers directly regardless of complexity, citations or retrieval. `owner` (default) holds every answer for owner review, including exact quotes. Only `pa` asks the same resident PA to review the draft in a separate turn. None changes admission, destination or Worker permissions.
- In `mesh.phase = release`, PA checks the exact `proposedReply` against `mesh.policy.rules`, the original `goal`, request type and shareable `evidence`. Return JSON alone, for example `{"requestId":"0123456789abcdef0123456789abcdef","decision":"allow"}`. Copy this turn’s `mesh.source.requestId` exactly. Choose `allow` to send, `reject` to withhold or `owner` to ask for review. This turn cannot edit the draft, dispatch a job or manage the instance. A missing decision, invalid format or mismatched ID requires owner review.
- If the local owner asks who sought advice today, use today’s Mesh summary and the resident session to check the source and status. Never send other nodes’ records to a visitor.

## Message synchronization and background reports

When Web, CLI, or a built-in IM channel accepts an authorized message, it also sends Shadow a copy. Buffered channels can notify the host through `onAccepted` in `ChannelAdapter.receive`. Direct channels can yield immediately. The host deduplicates by channel, account, and original message ID. PA replies, Worker reports, and reviews also enter the inbox. Only process memory holds the latest 300 synchronized records and up to 50 observation notes. Apart from `/job` addressed to PA, commands are copied without triggering observation. Commands and their echoes stay out of recent context for ordinary messages.

By default, each ordinary message starts a parallel observation. PA can reply without waiting. Shadow can suggest an alert using recent exchanges, active jobs, member capabilities, its own memory, and authorized external activity. Observation alone cannot dispatch work or notify users. When a job returns, Shadow reviews the original goal and available evidence. On its next tool-free turn in the same main session, PA reads the exchanges linked to the request, execution result, review, and PA memory, then decides how to respond. Ordinary chat does not wait for job delivery. Disabling `reactive` pauses these Shadow model calls and targeted verification while retaining synchronization and PA reporting. Scheduled patrols have separate settings.

Execution success means the executor finished normally. Goal attainment is stored separately as `done`, `partial`, `blocked`, or `unknown`. If a lack of public search capability blocked the job, PA may select a configured [web search Worker](Workers.md#public-web-search) for one follow-up check linked to the original job and route. The user receives only PA's answer. Raw output is available in job details and the main trace. The local job database stores Shadow reviews and PA reports so a restart can reuse saved judgments and pending deliveries. An invalid model response leads to an explicit statement that the result could not be confirmed.

## Implemented in M2

The model should emit one JSON object in a single trailing control block, placing suggestions alongside the single action. For v2, if one block contains an action object and a suggestions-only object on separate lines, the host merges them before validation. It executes nothing for two actions, multiple blocks, or truncated output. For management operations, the host reads the settings back and generates the receipt, so the model can omit introductory text. Dispatch and verification still require a human-readable body. A parse failure appears as `reply.parse` in the trace and produces no dispatch event.

- A trusted final reply can answer directly, dispatch work, request verification, or initiate one [instance management action](M2.md#startup-prompts-and-conversational-management). Management is available only in a trusted main conversation and is mutually exclusive with dispatch or verification. One response may request at most one check. Targeted verification and batch dispatch cannot run in the same response. Shadow's parallel observation continues independently. PA may dispatch after a check but cannot request another check recursively.
- Each user input gets a `traceId`. A verification request has a unique SQLite record and a short ID such as `r1`. Channels bind inbound message IDs to the bot and direct chat. Identical IDs on different accounts are processed separately. Shared connections use one main session. Independent connections each have their own PA and Shadow.
- Targeted checks requested by PA default to [localLookup](../../packages/core/src/shadow.ts). A job ID takes priority. Without one, a question can name a Shadow note path to look up job IDs referenced there. PA never receives the note body. With no explicit ID, questions about a report or previous task retrieve recent reports. The lookup returns up to three successful results, each limited to the first 2,000 characters. It also supports up to three named quick preferences, each limited to the first 500 characters. Hosts can add authorized read-only sources via `Delivery.lookup`. There is no general web search here. An empty result leads to an explanation of what is missing.
- Web, IM, and CLI use the same instructions for each role. Shadow verifies in its own continuous session. The first 1,000 characters of its advice go back to PA with the evidence. A control block in the verification result fails the check.
- Shadow verification and PA's second reply each have a separate timeout, 45 seconds by default. Another user message does not cancel an earlier request. PA queues the decision in the original session, considers the latest conversation, and preserves the original request and reply target. Starting a new session explicitly cancels old pending checks. Use `/dismiss r1` to cancel just one. How well natural-language corrections work depends on the model.
- Pending checks resume after a restart. Saved replies are sent again without repeating inference. Pasa finds committed dispatches by the original trace to prevent duplicates. Verification questions and replies are local application state. The trace stores no bodies. The Web message list lives only for the current process. An exit after receipt but before foreground processing finishes may lose that turn. See [M2 verification](M2.md).
- Editable drafts have been verified on Web. CLI and the four IM plugins show text options. Each response allows up to four suggestions and filters malformed entries and slash commands. The approval buttons below illustrate optional plugins. The receiving console handles [single-request Mesh approval](Mesh.md#who-approves).

## Reply destinations

The user can simply say, “Send this to Rain's WeChat too.” The inbound header still says the message came from Star on WeChat. Every time PA can select recipients, the host includes the connection IDs and channel labels actually available for this turn. This list supersedes any earlier list in a resumed session. PA can select both WeChat connections at once. The proactive notification default applies only when a target is omitted. Shadow receives a copy with the source. The host saves the route and keeps QR login credentials, delivery context, and full address objects out of the conversation.

If `im-rain` and `im-star` are available, PA can announce a weekend book club meeting at 3 p.m. and select both recipients in the same trusted final reply.

```text
周末读书会定在下午三点。
<<<PASA_ACTIONS_V2>>>
{"recipients":["im-rain","im-star"]}
<<<END_PASA_ACTIONS>>>
```

- When `recipients` is omitted, replies go back to the sender. Scheduled messages follow the rule. Startup greetings and rules without a target use the proactive notification default. With exactly one shared IM connection, automatic selection uses it. With none or several, it uses Web. Change the default in channel settings.
- An array replaces the destinations for this request. It may appear alongside `jobs`, `shadow`, or `suggestedReplies`. The host validates the entire list of IDs, deduplicates it, then binds it to the request. Unknown or isolated destinations prevent dispatch. Subsequent verification and Worker reports retain the selection. Retries track success separately for each original account and never redirect a failed delivery to another bot.
- Top-level `recipients` applies only to this request. `manage.recipients` persists on the [schedule](Schedules.md). When changing the time, omit it to keep the existing selection or set it to `null` to restore the default. `[quiet]` suppresses only outbound messages for this turn. Control actions and background records remain in effect.

## Interaction design and future validation

On its first turn PA uses only the current message, injected memory, and authorized conversation context. For a fast response, the host disables retrieval tools for PA and delegates scoped read-only retrieval to a separate Shadow session. Verify tool restrictions on each runtime and report any runtime that cannot enforce them separately. Time channel read or receipt acknowledgements independently from PA's first useful response.

| Path | When to use it | First reply | What follows |
| --- | --- | --- | --- |
| Direct answer | Existing information reliably answers a simple question | “You picked Simplified Chinese last time.” | End the turn without retrieval or dispatch |
| Quick acknowledgement → Shadow → second decision | Facts, freshness, or earlier findings need verification | “I'll check the numbers in the previous report.” | Request a short lookup at the end of the reply and free the foreground immediately. Once Shadow returns evidence, PA answers, asks a question, or dispatches work |
| Direct dispatch | The long-running task's goal, scope, and authorization are clear | “Got it. I'll organize the two reports separately.” | Submit `jobs` in the same turn. Show IDs after persistence succeeds. Workers run asynchronously and PA reviews and replies |

The first acknowledgement should identify the user's specific concern. Keep uncertain facts uncertain. Rely on host confirmation for each distinct state of receipt, queuing, execution completion, and successful delivery. Give an ETA only when an executor or comparable history provides a reliable estimate.

### Verification request and return

This v2 example checks the previous report's counting method and data date. The visible text and control block come from one trusted final reply. The host shows only the text and validated interactive elements.

```text
我先核对一下上次报告用的统计口径。
<<<PASA_ACTIONS_V2>>>
{"shadow":{"key":"check-basis","question":"核对上次报告的统计口径和数据日期"}}
<<<END_PASA_ACTIONS>>>
```

1. The host assigns a `requestId` to the original message and binds the message ID, requester, channel instance, original session, turn, context version, and `traceId`. Deduplicate by request ID and action key. The host binds source scope, budget, expiry, and read permissions. Shadow gets only the material needed for the check.
2. PA ends its turn after submitting the request. Shadow runs a short lookup in a separate session. The result carries the original `requestId`, a result ID, traceable source references and dates, a summary, a conclusion, and remaining uncertainty. Conflicting sources, access denial, timeout, and no matches have explicit statuses. Quoted content serves only as evidence.
3. The host deduplicates by original request and result ID, then queues the result for a later PA turn. PA checks source reliability, freshness, and the user's latest intent. With enough evidence, answer directly and cite the source. Otherwise ask a focused question, such as “The previous report used calendar months. Would you like me to check this month's data too?” If deeper research is authorized, PA requests a Worker through the same protocol and the host confirms queuing.
4. While A awaits verification, B can proceed normally. A's result returns only to A's message and audience, with a new span on the original trace. If the channel cannot quote the original, name the question in the reply. If B has corrected or cancelled A, mark the old result stale. Never let it overwrite B's context or dispatch work. On timeout or retrieval failure, explain the gap on the original request so the acknowledgement is followed by an answer.

### Acceptance and measurement

| Scenario | Pass criteria |
| --- | --- |
| Replay a known preference, a clear long job, and a question requiring evidence | Use direct answer, direct dispatch, and verification respectively. No first-turn retrieval calls. Ordinary answers need no control block |
| Shadow returns reliable sources, conflicting sources, no results, or a timeout | Cite reliable answers, explain conflicts or ask for clarification, and state missing evidence. Never invent a conclusion |
| A is slow, B finishes first, and A's result arrives twice | B does not wait for A. A wakes PA once and the reply still targets A. No dispatch for a cancelled or revised A |
| PA dispatches on a second decision, with simulated submission failure and result replay | Explain failure. Display an ID only after a successful commit. At most one job per action. Omit unsupported ETAs |
| Restart during processing | Trace each pending check by its original ID to an answer, clarification, dispatch, failure, or cancellation. A restart must never dispatch again for a delivered result |

Compare retrieval before the first reply with an immediate reply followed by verification as needed. Use the same runtime, model, device, and authorized dataset. Include everyday preferences, historical reports, changed facts, long tasks, and consecutive interruptions. Separate cold starts from warm sessions. Use [execution traces](Execution-Trace.md) for timing and correlation. Report sample counts and the following metrics by path.

- **First-turn latency.** Report P50 and P95 from host receipt to the first meaningful user-visible text. Report time to final answer separately so an acknowledgement does not count as resolution.
- **Accuracy.** Evaluate each case against verifiable sources and expected answers. Report appropriate clarification, correct expressions of uncertainty, and false claims separately.
- **Second wake-up overhead.** Record Shadow lookup time, queue time from the result's arrival until PA resumes, second-turn generation time, extra model calls, and actual token and cost figures where available.
- **Missed and out-of-order replies.** Reconcile by original request ID. Count overdue unanswered requests, wrong associations, duplicate deliveries, and duplicate dispatches. The acceptance set requires zero missed answers, zero replies attached to the wrong request, and zero duplicate dispatches. Consider broadening verification only after first-turn latency improves without reducing final accuracy.

## Suggested replies and approval plugins

The final reply can include optional `suggestedReplies`. Each item has only button copy (`label`) and editable draft text (`text`). Suggestions can stand alone or accompany reply text and a job receipt. The following example offers to send a prepared report or verify the data again. It assumes an installed plugin with an approval command and a pending action confirmed by the host.

```text
报告已整理好。要按当前预览发送，还是再核实一下数据？
<<<PASA_ACTIONS_V2>>>
{"suggestedReplies":[{"label":"同意","text":"/approve j42 action-7"},{"label":"进一步调研","text":"请继续核实任务 j42 的数据来源，暂缓发送。"}]}
<<<END_PASA_ACTIONS>>>
```

The host separates text, actions, and suggestions from a trusted final reply. Native structured output uses the same fields and validation rules. v1 retains its original contract. Showing a suggestion never submits a job, invokes a tool, or grants permission. Keep valid text and discard invalid suggestions. If the control block is truncated, the version unsupported, or parsing unsuccessful, hide machine content and execute no action without full validation.

[ChannelCapabilities](../../packages/types/src/channel.ts) supports `suggestedReplies`. Each channel instance declares `draft`, `copy`, or `text`. Text options are the default.

| Capability | Behavior |
| --- | --- |
| `draft` | Selecting an option fills the composer. The user can edit or cancel. Only an explicit send enters the normal inbound flow |
| `copy` | Show a copyable command or natural-language reply for the user to paste and send |
| `text` | List options and manually enterable text after the reply. Use this fallback for buttons that can only trigger automatic callbacks |

In the proposed approval flow, the host verifies referenced jobs and actions and binds user identity, channel instance, session, original message, job ID, action ID, parameter version, and expiry. The approval plugin checks the actual sender, authority, action, and current state. With no plugin, offer ordinary text suggestions only. Reject expired or completed actions, scope changes, and identity mismatches, and show the current state. Neither a bare “Agree” nor a button click substitutes for explicit authorization.

### Channel and authorization acceptance criteria

| Scenario | Pass criteria |
| --- | --- |
| Select “Agree,” edit, cancel, then explicitly send | Only the text actually sent enters the inbound flow. Selection and cancellation grant zero authorizations |
| Channel supports only callbacks, copying, or plain text | Offer safe copy or text options as appropriate. Keep the body readable and control JSON hidden in streamed fragments, final messages, and replay |
| Switch to job j43 and select an old suggestion for j42 | The target is still the original action on j42. Reject expiry, changed parameters, a different account, or another session. Leave j43 untouched |
| Deliver the same approval twice or edit the command to name a different job | Execute an action at most once. Revalidate the edited command's target and permissions. It inherits no authority from the old suggestion |
| Ordinary chat, suggestions alone, or suggestions with dispatch | Answer ordinary chat directly. Suggestions alone create zero jobs. Only validated job fields trigger dispatch |

## Future tests on real clients

Start with editable Web drafts. Test Feishu and Lark separately for card interactions, identity, and fallback behavior. Check WeChat interactions for the account type actually connected. Distinguish Telegram button callbacks from draft support. Record the client, version, measured capabilities, fallback results, and authorization cases for each combination. Default unverified combinations to text options.
