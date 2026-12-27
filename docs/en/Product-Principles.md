# Pasa product principles

[简体中文](../Product-Principles.md) · **English**

**Pasa = Personal Agent + Super Agent.** We want people to be able to hand work to a partner they can trust over time. It understands how an individual or team works, remembers past decisions, communicates with warmth, brings specialist Workers together, and follows up when it sees an opportunity worth pursuing.

Use these principles to decide which features belong in Pasa. See the [roadmap](Roadmap.md) and [M2 verification](M2.md) for current capabilities, tests, and limits.

**Only PA can start a Worker job.** Every entry point brings the request to PA first. Users, timers, Shadow, and executors each have distinct message headers. PA's trusted reply determines the next step. Prioritize speed for everyday replies and recoverability for memory and execution. See [Message flow](PA-Interaction.md).

## Reduce effort and make results verifiable

The owner describes the outcome. PA finds a suitable capability, acts, reads back the result, and explains it. Complete routine reversible operations directly within the authorized scope. Explain consequences and required permission before accessing new resources, exposing anything externally, or making irreversible changes. When something fails, explain where it stopped, what already happened, and how to recover.

- **Express preferences in instructions first.** Start with the PA, Shadow, or Worker startup prompt for names, tone, division of work, verification methods, when to interrupt, and delivery format. Software enforces actual permissions, execution state, persistence, deduplication, and recovery. Before adding a setting, identify a real case where instructions alone would fail.
- **Use the same instance design for individuals and teams.** Reuse restrictions enforced by the messaging platform. Add a local allowlist only where needed. Context can be shared or isolated by trusted scope. Teams sharing a conversation, working memory, and specialist Workers are a first-class use case. Plugins can supply identity, roles, approvals, and isolation policies as needed. See [Conversation access and context](Workspaces.md).
- **Establish trust separately across nodes.** Members can chat with the team PA or use their own PA through [Mesh](Mesh.md). Set consultation, delegation and outbound replies independently for each direction. Grants cannot be passed on. The receiving PA keeps track of requests and results, answers directly or selects a specialist. The host checks the origin on arrival and enforces permissions before a Worker starts. Replies can go directly, through PA judgment or to the owner for review. Text from a peer cannot establish owner authority or prove approval.
- **Keep the Kernel small and stable.** Built-in and third-party plugins follow the same contract. Swapping runtimes should require no changes to the main workflow. Every extension must preserve startup, delivery, and recovery.

## Design for PA as the first operator

Ship each feature with an entry point PA can discover, call, and verify. Choose a service interface, CLI, or structured reply protocol to suit the task. Generate a self-management skill that reflects the workspace and runtime. Include runnable examples, failure handling, how to read back changes, and a clear account of unavailable capabilities. Users must always be able to inspect and intervene.

Start a new instance with a one-time conversation. Listen to what the user needs now, then gradually learn their preferred name, tone, and division of work. Explain how Workers accept jobs and when Shadow can check in. Let the user skip, pause, and resume. On completion, disable only the Pasa-generated introduction. Keep the user's instructions, preferences, and jobs.

**Acceptance scenario.** The owner says, “Every weekday at 9 a.m., have Shadow give me a casual roundup of work in progress.” PA creates the reminder, reads back the time, scope, and tone, and briefly confirms the result. After a restart, onboarding stays complete. The owner can say “Make that 9:30” or “Turn it off for now.” The Web console shows the same rule and status.

## Acknowledge requests promptly

PA handles memory, communication, dispatch, and follow-up. Use existing context on the first turn to minimize tool round trips. Answer simple questions directly. For a clear long-running task, append a structured action to the natural reply in the same turn. The host returns a job ID after saving the job. The user can immediately move on to another topic.

When uncertain, acknowledge the request and say what needs checking. Shadow gathers authorized evidence and wakes PA to answer, clarify, or delegate to a Worker. Link the result to the original request. An older request must never override a newer decision. Measure time to the first useful reply, final accuracy, overhead of a second wake-up, missed answers, and duplicate deliveries separately.

Prefer editable drafts for suggested replies. Channels without that capability can offer text or copyable commands. Selecting a suggestion alone grants no permission. See the [main conversation protocol](PA-Interaction.md).

## Proactive help for current work

Shadow watches authorized goals, session activity, and job changes. It evaluates relevance, value, and timing. Wake PA to contact the user only when something deserves their attention. PA acts within its authority and checks the result while Shadow keeps watching. Use deduplication, budgets, time windows, and user feedback to limit interruptions. Stay quiet for routine changes.

**Trusted updates.** The owner selects a trusted source. By default, Shadow evaluates changes. When an update is worthwhile, PA explains the benefits and risks and asks the owner. The owner can also grant ongoing permission for automatic installation. Report installation and activation separately and retain a recoverable previous version. After an upgrade, Shadow considers the user's current work before suggesting that PA recommend a new capability. Stay quiet when there is no connection. High-privilege features require separate consent. [Local npm updates](Updates.md) cover version and installation checks, activation on the next start, and Shadow follow-up. The production release source and comprehensive post-upgrade service health checks still need validation.

## Respect existing developer workflows

Developers should be able to launch Codex, Claude Code, or DeepSeek Harness directly. Collect authorized hooks or structured events once. Use the same stream for [execution traces](Execution-Trace.md), the [activity view](Local-Task-Collection.md), and Shadow wake-ups. Keep unresolved origins unknown and count known Workers only once. Distinguish a turn ending from a session ending. External session starts and ends can wake Shadow, and routine patrols can find running work. Observation grants no control over a session.

A trace should lead from the user's message through models, tools, background jobs, state changes, and delivery. Failures, cancellations, retries, and recoveries must be identifiable. Keep only necessary structured metadata by default. Leave unreported usage and cost unknown. Require explicit permission and retention limits for detailed content. Never collect hidden reasoning.

Prioritize IM for everyday conversations. Integrate and test Feishu, Lark as a separate platform, WeChat, Telegram, Web, and CLI according to each channel's capabilities. The Web console opens on **Overview** with current operating status. In **Pasa Club**, choose a member, then inspect chat, traces, memory, and settings. Shadow chat is read-only and shows received messages and processing results. Enable debugging in instance settings to expand each turn's input and output directly in the trace. **Tasks** centers on schedules and heartbeats, with run records linking back to their sessions. The optional **Mesh** tab shows connection status, permission direction and delegation activity. Keep conversations warm and interactions editable. Display real status and use only fictional data in examples.

## How to choose the next step

1. Make the local and IM path from PA to Worker and back to the originating channel reliable and recoverable. Keep plugins replaceable and execution traceable.
2. Use real tasks to validate proactive Shadow behavior, self-management, fast responses, and capability differences between runtimes and channels.
3. Verify node trust, revocation, failure recovery, and result deduplication between two independent instances before opening optional Mesh collaboration.

Every proposal should answer three questions. Which step can the user skip? How can we prove the change took effect? If it fails, how will the user know and recover? Count only verified capabilities as delivered.
