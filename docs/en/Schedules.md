# PA schedules and Shadow heartbeats

[简体中文](../Schedules.md) · **English**

[Tasks](http://127.0.0.1:4173/#tasks) opens on **Schedules**. PA schedules appear on the left and Shadow heartbeats on the right. Narrow screens stack them vertically. Create, edit, pause, enable or delete either type independently. With no rules yet, choose a template to prefill an editable form. The rule starts only after you confirm creation. The chat option puts an example in PA's composer so you can edit it before sending.

For [daily handoff](Daily-Memory.md), ask PA to change the time or instructions, or use [Settings → Memory review](http://127.0.0.1:4173/#recall). This built-in review needs no separate schedule.

## Ask PA to schedule work

Try “Every weekday at 9 a.m., have the editor review the articles awaiting publication and tell me the outcome.” PA can use its self-management skill to create a rule, then read back its local time, status, notification preference and message summary. Follow up with “Move it to 9:30” or “Pause it for now.” PA and Web manage the same rules.

To use the form, create a schedule and write the message you want PA to receive. Include a specific Worker, tone and delivery format in that message if desired. The schedule sends the message even when no jobs are active. PA decides whether to delegate based on the request and available capabilities.

| Preference | `notification` | Guidance to PA |
| --- | --- | --- |
| As needed | `auto` | Default. Tell me when there's something worth sharing. |
| Always notify | `always` | Report the outcome every time. |
| Quiet | `quiet` | Process normally and leave the result in the console. |

All three go to the primary session with a copy to Shadow. PA sees the notification preference in the message. A leading `[quiet]` in a trusted final reply suppresses that user notification while valid actions still run. Quiet is guidance and provides no privacy or delivery guarantee.

## Choose recipients

Ask “Every weekday at 9 a.m., send the briefing to Alex on WeChat and Sam on Telegram.” You can also select multiple recipients on a PA schedule, checking the channel and label for each. Local Web and shared chats are available. Independent contexts are excluded. Heartbeats have no recipient setting because PA decides whether to notify.

- **Leave the list empty or restore defaults** to follow [proactive notification settings](IM.md#message-destinations). Automatic routing uses the only shared IM connection if exactly one exists. With none or several it uses local Web alone. Explicitly choose Web to keep delivery local.
- **Select recipients** to reuse the list on every run. PA's final reply may override it for that run, including subsequent Worker reports for the same assignment. The next occurrence uses the saved rule again.
- **Removing, rebinding or isolating a connection** pauses rules that selected it and clears their recipient lists. Choose new destinations before enabling them again. Renaming a connection leaves delivery intact.

## Schedule Shadow patrols

Create a [Shadow heartbeat](http://127.0.0.1:4173/#tasks/heartbeat). A basic patrol asks Shadow to look for progress, blockers and decisions needing your attention. For a custom patrol, try “Watch only jobs close to deadline. Tell me if they're blocked.” Both store instructions as `prompt`. Heartbeats wake Shadow, which sends important findings to PA to decide how to respond. For a regular business briefing every time, use a PA schedule with required notification.

A heartbeat can receive a snapshot of running job count and up to ten jobs' IDs, Workers and ages in minutes since creation. With activity sharing on, it also includes the number of active external sessions and up to ten runtime and update-time pairs. Snapshots exclude job text, file paths, external session IDs and user messages. Custom patrols still trigger with an empty snapshot.

## Follow results

In [run history](http://127.0.0.1:4173/#tasks/list), filter for schedules and wake-ups, then click a title to open the corresponding PA or Shadow trace in Pasa Club. Activity changes can also wake Shadow. These entries share the Shadow wake-up label. Older records without rule names show only role and event type. The Shadow observation section at the bottom of Tasks shows session patrols, recent wake-ups and file checks separately. Sampling activity alone creates no Worker jobs.

When PA delegates, the background job gets its own entry. Click its title to open the Worker session or its trace to inspect steps. Expand details for the complete goal, executor, tool calls, reports and technical events. Authorized local observations stay read-only. For one-off work, the delegation button sends the request to PA first.

## Rule format and timing

This example contains a PA rule and a heartbeat. Both use the service host's local time.

```json
[
  {
    "id": "brief",
    "days": [1, 2, 3, 4, 5],
    "time": "09:00",
    "prompt": "Ask the editor to review articles awaiting publication and tell me the outcome.",
    "enabled": true,
    "notification": "always"
  },
  {
    "id": "patrol",
    "days": [1, 2, 3, 4, 5],
    "time": "09:30",
    "intervalMinutes": 60,
    "until": "17:30",
    "prompt": "Watch jobs close to deadline and flag blockers.",
    "enabled": true
  }
]
```

- `days` uses 1–7 for Monday through Sunday. Each selected day defaults to a single occurrence. Repeating within a window requires a whole-minute interval and a later end time on the same day. The example runs hourly from 09:30 through 17:30 inclusive.
- Setting `notification` makes a PA schedule. Omitting it preserves the heartbeat semantics of existing rules. Both types share the same ID space. Create a new rule and disable the old one to change type.
- A PA rule can include `"recipients":["web","wx-reading"]` if a shared connection called `wx-reading` exists. Use actual connection IDs. Labels, platform user IDs and `auto` are invalid. A supplied list must be nonempty with no duplicates. Omitting it when Web saves a complete rule follows the default.
- PA can send `{"manage":{"op":"schedule","id":"brief","recipients":["web"]}}` to limit the briefing to local Web. Partial updates preserve omitted `recipients`. Set it to `null` to restore defaults. **Top-level** `recipients` selects destinations only for the current reply and related delivery.
- The `schedule` operation under `manage` patches by ID, preserving unspecified fields. Set both `intervalMinutes` and `until` to `null` to stop repeating within a window. Web uses `POST /api/schedules` with the complete rule under `save`, `{"id":"brief","enabled":false}` to pause or `{"id":"brief","remove":true}` to delete.
- The scheduler checks on startup and every ten seconds afterward. Each rule ID fires at most once per local minute. Pasa records that minute before execution so a restart or uncertain delivery won't trigger a duplicate. It skips occurrences missed while offline or while that rule is still running. Editing, pausing or deleting sends a cancellation signal on the next check. Sent messages and dispatched Worker jobs remain in effect.

## Host integration and testing

`startSchedules` sends PA rules to `scheduled(rule, traceId, signal)` and heartbeats to `heartbeat(rule, traceId, snapshot, signal)`. The host queues work, starts timing when a turn begins, records traces, handles cancellation and delivers results. Without `scheduled`, PA occurrences are neither consumed nor redirected to Shadow. Only older hosts without `heartbeat` retain the previous snapshot-summary behavior.

After building, run `node --test test/m2-schedules.test.mjs test/task-center.test.mjs test/schedule-recipients.test.mjs test/multi-im.test.mjs`. Tests use simulated clocks, temporary SQLite and mock channels to cover pause, cancellation, restart deduplication, session navigation, consistent Web and PA edits, multiple destinations and rebinding. A real model's ability to complete the requested work depends on the capabilities you connect.
