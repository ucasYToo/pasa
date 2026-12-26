# Daily memory and handoff

[简体中文](../Daily-Memory.md) · **English**

A new session needs to know what was agreed and what still needs work. The primary agent (PA) reviews its session, then Shadow checks the draft against its own observations. Pasa saves the results together. To view, edit, or restore a previous version of a file, select a member in Pasa Club and open **Memory**.

## Choose a time and review instructions

Open [Settings → Memory review](http://127.0.0.1:4173/#recall). Choose a daily time in the Pasa host’s local time zone. The default is `03:00` in 24-hour `HH:mm` format. Add up to 4,000 characters of instructions or leave the field empty for the defaults. Changes take effect on save. PA and Shadow receive these instructions during handoff. Shadow also uses them when reviewing a Worker’s results. They guide what to keep without changing the file scope or write rules.

You can also tell PA “Review memory every day at 02:30. Prioritize confirmed decisions and unfinished tasks.” PA uses `pasa-manage` to update the same settings. The action in its final reply can include both fields.

```json
{"manage":{"op":"dailyMemory","lang":"en","time":"02:30","prompt":"Prioritize confirmed decisions and unfinished tasks."}}
```

Later, say “Just move the review to 04:00.” PA can submit `{"manage":{"op":"dailyMemory","lang":"en","time":"04:00"}}`. Omitted fields keep their values. An empty `"prompt":""` restores the default instructions. The receipt and `{"manage":{"op":"status","lang":"en"}}` report the effective time and whether the instructions are custom. Shadow can check the same fields in `platformSettings.dailyMemory`. Open Settings to see the full instructions.

Pasa completes one scheduled handoff per local date. Moving the time later after a successful handoff won’t trigger a second one. If the service is offline during the scheduled minute, it skips that review. Simulated runtimes skip automatic reviews. No separate schedule or heartbeat is needed.

## Review now

To capture progress as soon as you finish a piece of work, open [Settings → Memory review](http://127.0.0.1:4173/#recall).

You can also tell PA “Review memory now.” PA submits `{"manage":{"op":"reviewMemory","lang":"en"}}` and acknowledges the request. Ask “How did the review go?” to check the result. Repeated clicks while a review is running return the same run’s status.

1. Save your review instructions first. Select **Review now** to run the saved instructions with real models. Usage charges may apply. This option is unavailable with simulated runtimes.
2. PA and Shadow review the shift so far. Pasa writes the results to core memory (`core.md`), topic notes (`notes/`) and raw archives (`raw/`). Shadow also reviews each participating Worker with results to record.
3. Check the review status and counts of successful and failed Worker reviews. If the review fails in part or in full, select **View PA trace** or **View Shadow trace** to investigate. Select a member in Club and open **Memory** to inspect the files.

A manual review keeps the current shift and all sessions open. It leaves the service running and preserves Shadow’s `daily/TODAY.md`. If you review progress in the afternoon, the scheduled handoff still runs at its usual time and merges later changes. PA and Shadow use the `manual-` prefix for manual archives in the shift’s dated folder, leaving the scheduled handoff its own files.

## Open the files

Start a persistent instance, select a member in Club and copy the folder path under **Memory**. The default folders are `.pasa/agents/pa/`, `.pasa/agents/shadow/` and `.pasa/agents/workers/<member ID>/`. A custom job database uses `<database path>.agents/`. The temporary demo clears its data on exit.

| File in each PA and Shadow folder | Purpose |
| --- | --- |
| `CLAUDE.md`, `AGENTS.md` | The host selects the first for Claude and the second for Codex and DeepSeek. It expands `@SOUL.md` and `@memory/core.md` through the runtime's instruction parameter. PA's entry also lists two shared Shadow files. The host includes their contents once in the startup message. Workers do not inherit PA's persona through the project root |
| `SOUL.md` | Add preferred names, tone and agreements below `<!-- pasa:user -->`. Upgrades refresh untouched system sections and preserve the owner section verbatim. Startup prompts in Settings apply separately |
| `memory/core.md` | Editable core memory. It starts empty. Keep stable facts and standing agreements here |
| `memory/notes/` | Distilled topics such as `notes/tea.md`. PA can ask Shadow for `Pasa memory tea` or a specific file |
| `memory/raw/` | Dated shift sources and any Markdown you add. Use an exact path such as `Pasa memory raw/visit.md`. Keyword searches skip this folder. Pasa never archives chats here automatically |
| `.claude/skills/`, `.agents/skills/` | PA's `pasa-manage` describes available actions. Shadow's `pasa-inspect` explains how to check active settings in `platformSettings`. A connection count alone does not prove a channel is online |

Quick preferences live in `pa/preferences.json`. Club reads the same memory files as your editor. Pasa picks up manual changes on the next read and stores revision snapshots in `.history.json` beside the role folders. Refresh after an edit conflict. Back up the entire folder and treat it as private plaintext. This preview starts from files and skips imports from old test databases.

Topic queries match a keyword or relative path and return up to three excerpts of 1,000 characters each. Search reads the first 32 KiB per file and checks up to 256 topic entries. Shadow receives its own private notes. PA gets shared evidence and Shadow's answer.

### Shared Shadow notes in PA’s entry

Both PA entries list `@../shadow/memory/daily/HANDOFF.md` (previous handoff) and `@../shadow/memory/daily/TODAY.md` (current observations). On first start, restart, an explicit new session or a daily handoff, the host puts nonempty excerpts in this order inside the startup message’s `<system-reminder>`. Ordinary turns skip them. The index excludes Shadow’s core, private observations and archives.

## How each agent recalls information

Pasa appends role-specific guidance from `pasa-memory` to each agent's startup instructions. It explains the agent's responsibilities, where its memory comes from, and how to verify information. The user's startup prompt stays separate. Historical material provides background and cannot authorize new actions.

- **PA** receives preferences, memory files, and shared handoff material from Shadow at startup. When a file or preference changes, the host supplies the new version in subsequent messages. PA uses no tools. It answers directly when the information is available and can consult Shadow when it needs to check something. Examples include `核对 j7` (check j7) and `Pasa memory notes/facts.md` (look up the PA memory file).
- **Shadow** receives shared memory and its own notes when observing a user request. The built-in verification service can look up evidence by preference key, PA file path, or job ID. If a question names a Shadow notebook, the service extracts only the job references and retrieves the corresponding reports. It never sends the notebook text back as evidence.
- **Workers** receive their own current memory files when they take on a job. To ask a Worker to revisit today's results, PA can include `回顾笔记 春茶，列出备选` (review the spring tea notes and list alternatives) or `核对 j7` in the goal. Pasa runs the lookup before execution, so the Worker never needs to open the database. An isolated public web search Worker receives only the public search instructions and task, with no memory files or past replies.

## Worker notes and archives

Select a Worker in Club and open its daily notes under **Memory**. The list reads nonempty final replies directly from that member’s successful jobs in the current shift. Completion time determines which shift a job belongs to. With a daily review at 02:30, a job finishing at 02:29 belongs to the closing shift. A job finishing at 02:30 belongs to the new one. Select a job number to open its original session. The replies remain available there after handoff.

Ordinary jobs do not include a full day of replies. For an explicit lookup, use a job reference (`j7`, `#7`, or `任务7`) or a phrase following `回顾笔记`. Phrases match the job goal or final reply. A job reference takes precedence. With no phrase, the lookup returns recent records. The host includes up to three of the newest matches, at most 1,000 characters each, with job IDs, timestamps, and a marker for truncated text. No matches means an empty list. The original job text and idempotency key stay unchanged.

### Choose which Workers participate

In **Pasa Club**, select a regular Worker, open **Settings**, toggle **Include in memory reviews** and save. You can also tell PA “Turn off memory review for the reviewer only.” Regular Workers default to `memoryReview: true`. Turning it off skips both manual and scheduled reviews for that member. Existing memory stays in place, and jobs and daily notes continue as usual. Public web search Workers always skip review.

### Find a result after review

Shadow uses separate temporary sessions to review one participating Worker at a time. It collects nonempty final replies from that member’s successful jobs across all sessions in the shift and processes them in batches when needed. It skips idle members and jobs without a matching current member. A successful run may still have open questions.

Each member’s files live under `.pasa/agents/workers/<id>/memory/`. Suppose job `j7` finished during the shift that began on January 5.

| What to recall | File | How to use it |
| --- | --- | --- |
| Durable conclusions | `core.md` | Shadow updates only the daily block, preserving other text. The Worker receives core memory with the next assignment |
| Facts and open tasks | `notes/facts.md`, `notes/todos.md` | Include the literal phrase `成员记忆 notes/facts.md` in a goal for the same member |
| Original final reply | `raw/2027-01-05/j7.md` | Include `成员记忆 raw/2027-01-05/j7.md` in the goal. Long replies continue in `j7-2.md`, `j7-3.md` and so on. Request each part by its exact path |

Pasa deduplicates each member’s raw replies by shift start date and job ID. For example, if a manual review archives `j7`, you can change the instructions and select **Review now** again. Shadow can reconsider `j7` while keeping a single copy of the original reply. Scheduled handoff merges results that have yet to be archived.

Startup skips topic notes and raw archives by default. The archive contains final replies and excludes tool traces. Pasa commits each member’s changes as a separate batch. If one review fails, the others continue. Open **Pasa Club → Shadow → Trace** to inspect the result. Existing Worker sessions stay available for follow-up work.

## Where to find the reply protocol

Open `pa/CLAUDE.md` or `pa/AGENTS.md`. The two files share one template covering source labels, greetings, direct answers, Shadow consultation, delegation, resumption, suggestions, settings, delivery and Worker reports. A direct answer needs only text. For an action, PA appends one delimited object to its final answer. For example, PA can check the date of a book club report.

```text
I'll check when the last report stopped counting registrations.
<<<PASA_ACTIONS_V2>>>
{"shadow":{"key":"check-date","question":"Check the cutoff date in report j3"}}
<<<END_PASA_ACTIONS>>>
```

The host validates the action and shows only the first line to the user. Shadow follows its own instructions for that event and advises PA. Examples use fictional job numbers, members and recipients. The current turn supplies actual capabilities, numbers and routing rules. The [protocol test](../../test/startup-protocol.test.mjs) parses the examples from the template itself.

## Where the skills live

The role folders contain PA's management skill and Shadow's inspection skill. The main working directory and ordinary Worker projects also get a generic `pasa-memory` guide. Existing project files are preserved. The table shows defaults for a new project.

| Runtime | Entry | Memory skill in the project | How Pasa supplies role instructions |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/skills) | `CLAUDE.md` | `.claude/skills/pasa-memory/SKILL.md` | `--append-system-prompt` |
| [Codex](https://learn.chatgpt.com/docs/build-skills) | `AGENTS.md` | `.agents/skills/pasa-memory/SKILL.md` | `developerInstructions` |
| DeepSeek Harness | `AGENTS.md` | `.dsh/skills/pasa-memory/SKILL.md` | `personaPrefix` |

The locally tested DSH 0.3.0-rc.5 also discovers `.agents/skills/`, so role folders can share the Codex copy. Managed Claude and DSH sessions disable automatic discovery. The host passes the expanded entry and the applicable guidance directly. PA needs no file tools or global skills. Other adapters can [declare their own layout](Plugins.md).

## How PA and Shadow hand off

The following steps apply to scheduled handoffs. At the selected time, handoff takes a turn in both PA and Shadow queues. Later messages wait.

1. PA receives its last message of the shift. It reviews the conversation, current memory, preferences, previous handoff and shared observations. It returns changes in `facts` and `todos`, leaving unchanged fields blank.
2. Shadow checks the draft against the existing files. It returns six Markdown strings. Each nonempty field supplies the complete merged version. Blank fields preserve existing content. Write “No open items” to clear the list. Shadow can do this without file tools. The host performs the writes.
3. The host checks revisions and saves the changes, handoff summary and reset of the working notes in one batch. Archives use the date when the closing shift began. At 03:00 on January 1 that is December 31 of the previous year. Paths below are relative to each role's `memory/` folder.

| Layer | PA | Shadow | Update rule |
| --- | --- | --- | --- |
| core | `core.md` ← `core` | `core.md` ← `shadowCore` | Append a block once, then replace only the summary between `<!-- pasa:daily -->` and `<!-- /pasa:daily -->`. Preserve owner text outside it |
| notes | `notes/facts.md`, `notes/todos.md` | `notes/observations.md` ← `notes` | Merge ongoing facts, open tasks and private observations. Leave custom topics untouched |
| raw | `raw/YYYY-MM-DD/facts.md` and adjacent `todos.md` | `raw/YYYY-MM-DD/today.md` | Keep nonempty PA drafts and shared shift notes verbatim. Identical content is a no-op. Different content at the same path is a conflict. Full chats are excluded by default |

Shadow chooses what to share in `daily/TODAY.md`. Each entry is limited to 500 characters. Blank and consecutive duplicate entries are ignored. The file keeps the most recent complete entries that fit. If it contains observations, Shadow must supply `handoff`. A successful batch saves the summary in `daily/HANDOFF.md` and clears `TODAY.md`. An ordinary restart reads up to 1,500 characters from each. Shadow's personal core and observations stay out of PA's startup context.

The limit is 4,000 characters per document and 12,000 for resident memory per role. Each core summary and the handoff are limited to 1,500 characters. Invalid replies, conflicting edits or failed writes leave existing sessions intact. File storage supports rollback and recovery after interruption. Once the batch succeeds, both sessions close. PA starts afresh immediately and Shadow starts on its next event. Worker sessions continue.

## Local verification

```sh
npm run build
node --test test/{startup-protocol,role-files,runtime-layout,m2-daily-memory,m2-resident-flow,memory-batch,daily-memory-settings,daily-memory-ui}.test.mjs
```
