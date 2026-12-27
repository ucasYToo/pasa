# Pasa roadmap

[简体中文](../Roadmap.md) · **English**

The [product principles](Product-Principles.md) set the priorities. First, make the full path from request to result reliable and recoverable locally and over IM. Use real scenarios to improve Shadow, self-management, response time, and runtime support. Verify each Mesh capability before expanding access. Users own their settings. PA handles reversible everyday management, and the console lets users inspect and intervene.

## Available today

| Milestone | Working capabilities | Details |
| --- | --- | --- |
| M0 · Plugin foundation | Shared plugin contract, dependency and version checks, service discovery, lifecycle rollback, typed events, and interchangeable runtimes | [Write a plugin](../../README.md#write-a-plugin) |
| M1 · PA and delegation | Reply and dispatch in one turn, idempotent queuing, background delivery, restart recovery, memory, and causal traces | [Interaction protocol](PA-Interaction.md) |
| M2 · Local management console | Local Web console, concurrent IM direct chats and Web, specialist Workers, role startup instructions, one-time onboarding, management in chat, scheduled PA messages, Shadow heartbeats, verification and monitoring, Worker session continuation, versioned memory and daily handoff, local observation, and trace replay | [Verification and limits](M2.md) |
| M3 · Mesh | Ask another node a question or delegate to a selected Worker. Set consultation, delegation and outbound replies independently. Connect directly or via a self-hosted hub. | [Try three nodes](Mesh.md#try-three-nodes-on-one-computer) |

One instance supports multiple IM direct chats, shared or per-connection context, multiple recipients selected by PA, and multiple Workers. The Web console listens on loopback by default. No IM or cross-node connection is enabled by default. Next, test WeChat QR login, platform limits on proactive messages, and asynchronous delivery with real accounts.

[npm updates](Updates.md) have been tested with a local test source. By default, Pasa checks for updates and asks Shadow to assess them. Manual checks and authorized automatic installation are also supported. Installation retains the previous version. The new version takes effect on restart.

## Next interaction tests

- Keep “Summarize work in progress at 9 a.m. on weekdays” as a regression scenario for [natural-language management](M2.md#startup-prompts-and-conversational-management). Cover resumption after interruption, restart, edits, and pausing. Add reversible actions as capabilities become available. Keep PA's skill guide aligned with the current instance and express behavioral preferences without a new form for each one.
- Measure the relevance of proactive help, repeated reminders, and appropriate silence. Once a production release source is established, test [trusted updates](Product-Principles.md#proactive-help-for-current-work) with real release notes, Shadow reminders, and post-upgrade service health checks. Suggest a new feature only when it would help with current work.
- Test direct answers, asynchronous verification, and direct delegation using measured first-turn latency, final answer accuracy, second wake-up overhead, and missed replies. Use dedicated, authorized IM bots to test disconnects, redelivery, rate limits, and suggested reply fallbacks.
- Use one [session event stream](Local-Task-Collection.md) for developer traces, the activity view, and Shadow patrols. Check each runtime's observation capabilities separately. Never count external sessions again as Workers. Decide whether to wake Shadow and whether to notify the user separately.
- Improve model and tool usage reporting in [execution traces](Execution-Trace.md). Detailed capture requires explicit opt-in and source support. Establish redaction, retention, access, and export limits first. Mark missing data as unreported. Exclude hidden reasoning.
- Use visible long-term memory so users can explain things once. Shadow should raise an issue only with reliable evidence. PA should respond promptly and distinguish acknowledgement from completion by reporting progress, results, or reasons for failure.

## Channel admission and context scope (planned)

Channel adapters should reuse conversation restrictions enforced by the platform. Add a local allowlist or policy plugin only if the platform lacks controls or access needs to be narrower. Pasa separately handles shared context, per-user isolation, and per-conversation isolation. See [proposed configuration and acceptance criteria](Workspaces.md).

1. Verify actual access to direct and group chats and the effects of membership changes on each platform. Avoid duplicate lists where the platform enforces access. Reject unknown sources. Explain who shares what. Two people should be able to continue the same discussion, delegate jobs, and refer to shared working memory while asynchronous results return to their original chats.
2. Test isolation across model input, runtime resume, memory history, job queries and cancellation, Shadow, artifacts, and traces. Data must stay within its scope. A plugin that cannot guarantee isolation must never silently switch to shared context.
3. All combinations should support the same specialist Workers. Configure skills, tools, working directories, concurrency, and budgets according to execution needs. Add identity directories, roles, approvals, and auditing through optional plugins.

## M3 · Mesh

[Mesh](Mesh.md) is an optional console tab. A node may be online without granting access. Choose [consultation and dispatch separately](Mesh.md#three-independent-settings) in each direction. The receiving owner can deny requests, allow them, let the receiving PA apply local rules, or approve a specific request in Mesh. Outbound replies have a separate choice of direct release, PA judgment or owner review (default). The resident PA answers or selects an [authorized Worker](Mesh.md#delegate-to-specific-workers). Consultation allows at most a read-only check. Delegation also depends on the designated Worker, approval for the request and the runtime’s actual permissions.

A pairing lasts until revoked unless the receiver [limits duration or request count](Mesh.md#ongoing-and-temporary-access). Connect directly or use a [self-hosted hub](Mesh.md#self-hosted-hub) for discovery and encrypted relay. Joining a hub grants no access to another node’s capabilities. The two nodes assign their own job IDs and correlate the request with a common trace ID.

[Verification scope](Mesh.md#verification) distinguishes local transport and model checks from cross-device deployment. Next, verify Tailscale between physical computers and a remote hub. Cross-device activity summaries and continuing a Worker session from another node would require separate sharing controls. They remain proposals.

## Evolving the interfaces

Start with [startup prompts for PA, Shadow, and Workers](Workspaces.md#start-with-the-prompt) for collaboration habits, responsibilities, and delivery requirements. With each new capability, provide a way for PA to discover and verify it. The host and plugins enforce the delivery protocol, actual permissions, and job state.

Reuse service discovery and existing [channel](../../packages/types/src/channel.ts), [trace](../../packages/types/src/trace.ts), and [executor](../../packages/types/src/state.ts) extension points. Call context needs only the source, necessary reply routing, and optional identity and scope. This minimal example is for plugin design discussion. It is not part of the runtime API.

```ts
type CallOrigin = {
  source: string
  scope?: string
  requester?: string
  delegator?: string
}
```

Use the trace's `actor` for the executing role and `traceId`, `spanId`, and `jobId` for correlation across components. Reply addresses remain in host routing. Trusted adapters supply identity markers. Neither model text nor a marker alone grants access. With isolation selected, relevant operations must carry a verified scope. The Kernel needs no organizational model or role hierarchy.
