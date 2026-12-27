# Who can chat and who shares context

[简体中文](../Workspaces.md) · **English**

Pasa always uses the same PA, Shadow, Workers, jobs, memory, and channels. Who can start a conversation and what PA can refer to when answering are independent choices. Adding people requires no change of workflow or product mode.

**Current scope.** [Messaging channels](IM.md) support multiple direct conversations. By default they share PA, Shadow, jobs, and memory. For a new connection you can opt into independent context. Sessions and local databases then follow the bot and direct-chat binding. The original connection keeps its receive cursor. Web administrators can see all messages. Working directories and runtime accounts can still be shared. There is no file access isolation. [Mesh](Mesh.md) has separate cross-node grants. Generalized scopes and group chats remain design proposals.

## Start with the prompt

When a new need comes up, ask whether a change to the instructions can express it clearly. Start with the PA, Shadow, or Worker startup prompt for communication habits, division of work, procedures, and delivery formats. People can work differently without adding a switch or a workflow for every preference.

| Who decides | Example |
| --- | --- |
| PA instructions | “Acknowledge the request briefly. Ask the reviewer to check any release risks. When you hear back, tell me only the impact and the next step.” |
| Shadow instructions | “Check the report dates and sample sizes. For each discrepancy, show the evidence and what is missing.” |
| Review Worker instructions | “Compare the release checklist with the test report item by item. Sort findings by impact. Cite evidence for each and flag gaps.” |
| Host, runtime, or plugin | Which sources can connect, what data can be read, whether tools can write, whether a job is queued, and how to avoid duplicate execution after a restart |

Consider what happens if a model misses an instruction. PA can use judgment for “Try to interrupt me less.” If “Never send notifications at night” is a hard requirement, the notification plugin should enforce it before sending. Add software mechanisms only when a guarantee or reuse justifies them.

Edit the three roles' startup prompts in their **Pasa Club → Settings** views or ask PA to change them. [Worker instructions](Workers.md) use the same existing field. PA sees the first 300 characters of each member's responsibilities. Put “when to call me” first and detailed procedures later. See [Startup prompts and conversational management](M2.md#startup-prompts-and-conversational-management) for when changes take effect.

## Proposed configuration

**Manage conversation access in the original channel first.** When an administrator limits who can talk to a bot on a platform such as Feishu and the platform enforces that limit for the applicable message entry point, reuse the restriction directly. Add or remove members once on the platform. Pasa should require no extra accounts, directory synchronization, or duplicate list.

**Pasa determines where context carries over.** When the platform handles admission, users need to choose only the context scope. This example illustrates the proposed design.

```json
{ "contextScope": "shared" }
```

| Context scope | Example behavior |
| --- | --- |
| `shared` | One person can work alone. If two people have access, Lin can ask PA to review the release records and Zhou can follow up with “Which report is missing for the second item?” Each asynchronous reply still goes back to its original conversation |
| `user` | Both people can call the same review Worker. Zhou cannot retrieve Lin's report through job IDs, memory, or traces |
| `conversation` | Members of one project group can continue the discussion. A member who moves to a different authorized chat does not bring the original group's context along |

Use a local allowlist in the adapter or an optional policy plugin only when the channel cannot enforce admission or needs narrower limits, such as accepting requests from a single project group. Additional rules may only narrow existing access. Keep external entry points closed without a reliable basis for admission.

## Admission and context

1. **Verify the source.** The [channel adapter](../../packages/types/src/channel.ts) verifies that a message came from a configured channel instance and determines whether the platform enforces the relevant restriction at that entry point. Callback authenticity and sender authorization are separate checks. Receiving a callback, seeing the bot, or claiming an identity is insufficient. Reject unknown sources before reading history, calling a model, or adding anything to a queue.
2. **Resolve the context.** Shared conversations use a common scope within the instance. For isolation, a trusted adapter derives `scope` from the channel instance and authenticated user or conversation ID. Display names, message bodies, and model output cannot set or change it. If identity is missing or the plugin cannot guarantee the chosen isolation, report that it is unavailable. Never fall back to sharing.
3. **Carry the scope through the job.** ContextProvider, MemoryStore, and related plugins enforce scope at read time. The same boundary covers PA runtime threads, memory files and versions, recent jobs, tool results, Worker state, Shadow retrieval and notifications, activity, artifacts, trace queries, and exports. Even with shared Worker configuration, isolated scopes must never reuse history-bearing threads, caches, or temporary files across boundaries.
4. **Deliver along the original route.** Save source, scope, and reply address at request time. Retain those links during queuing, recovery, retries, and asynchronous wake-ups. Before sending, verify that the target is still authorized. Never deliver a user's private results to a group visible to others. An invalid address must never be replaced with the most recent sender.

Settings and chat entry points should say who shares what. For example, “You share this PA with the project group. Group members may refer to your direct messages, jobs, and results in later conversations.” Explain whether people admitted later can refer to earlier content. Changing isolation must never automatically merge histories or copy old shared material to each user.

## One path for jobs

A local machine or an always-on server can host specialist Workers with configured working directories. Members can ask that instance’s PA for help over IM. PA decides who should handle the job. Identity directories, roles, approvals and audits belong in optional plugins. The Kernel requires no organizational model.

**[Mesh](Mesh.md) establishes trust separately.** Each invitation grants access in one direction. The reverse direction needs a separate invitation. Grants cannot be forwarded. New grants default to unlimited use until revoked. You can [set an expiration or request limit](Mesh.md#ongoing-and-temporary-access) for temporary access. The receiving PA handles admitted requests in its usual queue. The host binds each answer to the original request and route. The peer receives the answer without synchronization of local memories, sessions or observations.

- **Consultation** `consult` allows answers from shareable knowledge. When the receiving owner includes Workers for consultation, PA can ask one for a read-only check. This does not grant access to private memories, other sessions or arbitrary files.
- **Dispatch** `dispatch` covers the [selected Workers](Mesh.md#delegate-to-specific-workers) on the receiving node. Each has its own quota and can be revoked separately. A Worker may read or change files within its existing local permissions. Adding a Worker later keeps it private.
- **Outbound replies** `reply` covers both consultations and delegated work in this direction. Choose direct replies, PA judgment or owner review (default).

[All three settings are independent](Mesh.md#three-independent-settings). For each request type the receiver can deny, allow, let its PA apply owner rules or require its owner to approve the specific request. Reply settings grant no execution rights. An external message cannot approve itself or change settings.

With a [self-hosted hub](Mesh.md#self-hosted-hub), trusted members of a small team share a hub join code. Joining lets them see online nodes. Delegation still requires a separate node invitation. Restrict access at the network level. Leaving clears the local hub credentials. Revoke the grant separately to withdraw delegation rights.

## Acceptance criteria

| Scenario | Expected result |
| --- | --- |
| Change scope without changing admission | Two people can continue a shared discussion. User isolation permits continuity for the same user across authorized chats. Conversation isolation permits continuity only within that chat. The set of people who can chat remains unchanged |
| Change admission on the platform | Adding or removing members needs no duplicate action in Pasa. Verify when the platform blocks new messages and whether revocation can be detected. Stop retries to known invalid addresses and label anything that cannot be verified |
| Concurrency and restart | Interleave dispatch and verification in two scopes using identical memory names and idempotency keys, then restart. Each recovers independently. No test marker from the other scope appears in model input, queries, notifications, versions, or traces. Cancellation, interruption, and new sessions affect the current scope only |
| Sharing and routing | Two authorized conversations use the same message ID and dispatch jobs that finish in reverse order. Both results and follow-up replies after Shadow checks reach their original messages. If a route expires, delivery never switches to a different chat |
| Cross-node delegation | Conversation access cannot bypass Mesh. Reject untrusted, expired, revoked, or out-of-scope requests. Retries after disconnects neither duplicate jobs nor charge quota twice. Correlate failure, recovery, and delivery with jobs on both ends within the permitted scope |
