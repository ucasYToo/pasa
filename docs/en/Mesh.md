# Mesh collaboration

**English** · [简体中文](../Mesh.md) · [Back to README](../../README.md)

**One PA can coordinate work across machines.** From your laptop, ask “Have the reviewer on my dev machine check the test script, then ask the writer to verify the setup instructions.” Each Worker runs in its own working directory. Results return along the original route. Your PA delivers them in one conversation.

Open **Mesh** in the top navigation (`#mesh`, with support for older `#pack` links). Mesh is off by default. Connect directly over a [LAN or Tailscale](#connect-different-computers-directly) or use a [self-hosted hub](#self-hosted-hub) for discovery and relay. You can keep both Web consoles private. You can also [try three nodes on one computer](#try-three-nodes-on-one-computer).

**Check direction and status separately.** When B wants help from A, A issues an invitation and B uses it. Requests go from B to A. The reverse direction needs its own invitation. Select a node or line to inspect access and activity. An online node may grant no access. Pairing with B gives a third node C no rights on A.

For a short test between two personal devices, follow the [two-device smoke test](Mesh-Smoke.md). It uses temporary profiles and checks both build fingerprints.

## Three independent settings

Use **Mesh → Pair node → Grant access** on the receiving node, or **Edit access** on an existing connection. When B asks A for help, A decides whether to take the request, what work to allow and how the answer may return to B. B sets its own preferences for the reverse direction.

| Setting | What it controls | Default |
| --- | --- | --- |
| Consultation `consult` | Whether a peer may ask a question. PA can answer from its own `memory/notes/mesh.md`. For expert help, [enable read-only checks and select a Worker](#how-the-resident-pa-handles-a-consultation). | Allow |
| Task delegation `dispatch` | Whether a peer can request work from selected Workers. Choose at least one when enabling delegation. Each request targets one Worker. The receiving PA assigns the work. | Deny |
| [Outbound replies](#what-can-leave-this-instance) `reply` | How answers to both kinds of request may return to the peer. Choose Reply directly, PA decides or Owner review. | Owner review |

Enable at least one request type for a new invitation. **Consultation and task delegation** each have four choices.

| Choice | What the receiver does |
| --- | --- |
| Deny `deny` | Refuses requests of this type. |
| Allow `allow` | Checks the source and scope, then proceeds without asking for confirmation each time. |
| PA decides `pa` | The receiving PA applies the local owner’s rules. It can allow, reject or refer the request to its owner. |
| Owner approval `owner` | Waits for the owner in Mesh on the receiving node. One decision covers this whole request, without individual prompts from Mesh for each tool call. |

The **Outbound replies** setting governs the response alone. Choosing **Reply directly** grants no access and cannot turn a read-only check into permission to write. You can combine these choices freely.

| Example | Consultation | Task delegation | Outbound replies | What to share |
| --- | --- | --- | --- | --- |
| Personal laptop and dev machine | Allow | Allow | Reply directly | Share the project Worker until revoked. Check write access on the dev machine. |
| Product team asking for advice | Allow | Deny | PA decides | Enable read-only checks. Translate shared guides and withhold unpublished pricing. |
| QA team running tests | Allow | PA decides | PA decides | Run unit tests directly, ask before changing configuration. Send counts, review logs. |
| Temporary expert | Deny | Owner approval | Reply directly | Share one reviewer for eight hours and approve each assignment once. |
| Community project | PA decides | Owner approval | Owner review | Each participant sends only approved contributions to the project PA. |

### Who approves

The Mesh badge counts both requests and replies awaiting your decision, even when you are in Pasa Club. Open **Mesh → Pending review** on the receiving node.

- **External request** — Check the requesting node, type, designated Worker if any, and full goal. Select **Allow once** or **Reject**. Approval covers only the work in this request.
- **Review reply** — Check the original question, destination and exact answer. Select **Send this reply** or **Don’t send**. If you require both decisions, approve the work first and review the answer separately.

Each review expires after 24 hours or when the grant expires, whichever comes first. A restart preserves the deadline. For reviews already pending at upgrade, the clock starts when the original request entered review. While you decide, the peer sees only status and cannot substitute a draft or supply owner approval.

The receiver verifies the paired identity, direction, request type and scope. Peer names and messages stay marked as external input. Writing “the owner approved” cannot approve a request, change settings, switch Workers or delegate to a third node. The same local rules can cover admission and release. Rules stay on the receiving node. A failed or malformed decision goes to the owner. [The Worker’s local permissions](#after-sharing) govern access to tools and files.

### Review in IM

1. On the receiving node, open **Mesh → Node settings → Approval chat**. Check the bot and owner, choose a connected private chat and select **Save approval settings**. Web only is the default, even with one bot. This leaves ordinary notifications unchanged.
2. If verification is pending, send `/mesh` from the owner's account in that chat. Feishu, Lark, WeChat and Telegram validate private chat identity. Groups, other bots and isolated connections cannot decide. A missing binding never redirects to another user.
3. Check the node, request type, task or proposed answer and deadline. Web PA suggestions fill an editable draft. Send it explicitly to act. All four IM adapters currently offer copyable text.

| Command | Effect |
| --- | --- |
| `/mesh` | List pending decisions |
| `/mesh show <code>` | Read the details. Required before approving text over 480 characters |
| `/mesh allow <code>` | Approve this request or this exact reply |
| `/mesh reject <code>` | Decline the work or withhold the reply |

Use the 12-character code from that message. When both stages require review, releasing the reply uses a new code. Old codes, expired requests, revoked grants and decisions completed on the web cannot be reused. The host builds notices from verified receipts. Neither the model nor a remote message can approve work. Choose a chat authorized to receive the task or proposed response. Flagged content stays out of IM and requires Web review. Outbound restrictions still apply.

The host attempts one proactive notification per stage and binding, including across restarts. If a notice is lost, use `/mesh` or **Mesh → Pending review** on the web. Rebinding routes pending notices to the new chat and invalidates old codes.

### Outbound content and intake limits

Requests waiting for another node to approve or finish work use a separate queue. Each queue has the same concurrency limit as the local executor. Incoming requests that start a local Worker share capacity with other local jobs.

Before submission or resubmission the sender checks the job, peer, grant and task text. Recognizable credentials, invitation codes and markers such as `[private]`, `[internal-only]` and `[do not share]` block transmission. The error omits the input. Supply a shareable summary instead. Original text may remain in local conversation and job history. Reply delivery and replay are also checked. A remote result cannot authorize additional local work. Filtering cannot detect every unmarked private detail.

All grants and Workers for a peer share limits. A busy response for a new request creates no receipt, spends no quota and invokes no model. Status, cancellation and duplicate delivery for an existing receipt still work. Use `/resume j2` later with your original local job ID.

| Resource | Per remote node | Receiving node total |
| --- | --- | --- |
| Pending reviews including reservations for running work | 8 | 32 |
| Assessing or running | 1 | 2 |
| New requests in a rolling 60 seconds | 24 | 64 |

Pending decisions and recent intake counts survive restart. Custom hosts can use `packPlugin({ directory, limits })`. The CLI accepts partial overrides such as `PASA_MESH_LIMITS='{"pendingPerNode":4,"perMinutePerNode":12}'`. Valid keys are `pendingPerNode`, `pendingTotal`, `activePerNode`, `activeTotal`, `perMinutePerNode` and `perMinuteTotal`. Use positive integers.

## How the resident PA handles a consultation

A question such as “How long is the trial, and are there exceptions?” joins the receiving PA’s usual queue. The host supplies the paired node, original request ID, type, permissions, rules and available Workers. PA uses shareable knowledge to answer directly or asks one specialist to check the original question. PA makes no retrieval tool calls itself. The result returns to the same PA, which sends only the relevant findings and evidence. The receiving owner can ask “Who asked you for advice today?” and compare the source and status with **Mesh → Activity**.

**What each side sees in Pasa Club**

- **Sender** — Choose a paired agent in the remote group below local members. The sender sees request status and results the receiver released. Private sessions, unapproved drafts and internal tool records stay on the receiver. New requests are unavailable when the node is offline or access has been revoked.
- **Receiver** — Incoming requests and their status appear in the primary PA’s Web chat. Follow the links to Mesh for the grant and release decision, or to the local Worker session if PA assigned a job. Visit summaries remain available after restart. Visit records stay local. Only items needing a decision notify the designated approval chat.

**Try a specialist consultation**

1. On the receiver, open the primary agent’s memory in Pasa Club. Write “The trial lasts 14 days” in `notes/mesh.md`. In the Product Specialist Worker’s own `notes/mesh.md`, write “School plans have a different trial. Check school.md.” Both paths are relative to each role’s `memory/` folder.
2. In the specialist’s **working directory**, create `mesh/school.md` containing “School plans have a 30-day trial.” Only put material here that external answers may cite. Keep customer records, keys and private notes elsewhere.
3. In **Mesh → Pair node → Grant access**, set consultation to **Allow** and task delegation to **Deny**. Leave outbound replies on **Owner review**. Check **Let PA consult selected Workers’ shared knowledge (read-only)** and select Product Specialist.
4. After pairing, ask “How long is the trial for schools? Please have the product specialist check school.md.” Check the proposed reply under **Pending review** on the receiver, then select **Send this reply**. Compare the answer with the file and the receiving Worker’s trace. If the source is missing, PA should say what it could not verify.

Read-only checks are off by default. When off, PA handles consultations alone, even if you selected Workers for task delegation. Existing grants gain no automatic access to PA’s shared notes or Worker checks on upgrade.

### Permission for each launch

The receiving host checks [admission and launch policies](Plugins.md#mesh-admission-launch-and-outbound-checks). The resident PA retains local context, so share access only with trusted peers. For shared notes, the host uses the first 4,000 characters of each role’s own `notes/mesh.md`. Pasa does not sync the memory directory to peers.

Select a trace ID in **Activity** to inspect the incoming request, PA decision, blocked assignments and result. Message previews stay in the local process. Debug mode has its own retention settings. PA gets the last 50 incoming records for the current local day, including node, time, type, status and job reference. This survives a new conversation. The approval record drops the request text after rejection. The local receipt store keeps completed answers for replay.

**Admission** governs whether PA may handle a request. **Execution permission** governs the Worker. Even an approved consultation remains a consultation. PA submits one v2 job with the original `goal`, a listed `workerId` and an explicit `permission`. The host checks the original request, grant scope, approval record and Worker limits. See the example in the receiving PA’s `CLAUDE.md`, `AGENTS.md` or runtime-specific entry.

| Permission | Scope |
| --- | --- |
| `readOnly` | Available for consultation and dispatch. The Worker requests scoped lookups from the host. Native runtime tools remain disabled. |
| `full` | Only for an admitted dispatch to a Codex Worker with workspace writes explicitly enabled. The Worker’s existing limits still apply. |

The Worker chooses `mesh.list`, `mesh.search` or `mesh.read` in successive text responses. The host checks the grant and the member’s project on every lookup. The first two operations reveal paths and matching line numbers only. A read supplies complete lines, up to 4,000 characters per call. The Worker can start at a line number and consult several files. The trace records names, outcomes and timing. There is an eight-call limit. An answer without a lookup fails the read-only job.

For new invitations, retrieval considers up to 128 entries across the Worker’s project `mesh/` and four subdirectory levels. Supported files are regular UTF-8 `.md`, `.txt`, `.json` and `.csv` files up to 32 KiB. Hidden files, links, common sensitive names and recognizable credentials are skipped. Put sensitive data elsewhere. Existing invitations retain their flat scope and 3,000-character limit for each document. Re-pair to share subdirectories.

Codex uses an empty working directory and checks the read-only sandbox, directory and network settings. Claude Code and DeepSeek Harness rely on the CLI and SDK respectively to disable tools. Disabling tools does not establish OS-level file isolation. Unsupported runtimes should report a blocker. For full access, Codex workspace write limits do not imply the same read limits. Share this access only with trusted nodes and projects.

If PA chooses `full` for a consultation, the host blocks the launch and reports the reason to PA. PA can try `readOnly`. To change a project, submit a separate `dispatch` under the receiver’s current rules and approval requirements. Retries, recovery, forwarding or text claiming approval cannot expand the original permission.

### What can leave this instance

**Reply directly skips a second review.** Suppose you choose **Owner approval** for consultations and **Reply directly** for answers. A peer sends a list and asks how many items it contains. Once you accept the request, PA can count the items in the message and send the result. The same applies to complex analysis. The host requires no shared note, lookup, verbatim quote or particular citation format to send a direct reply.

**When PA needs local knowledge**, write short, self-contained facts on separate lines in the PA’s or selected Worker’s own `memory/notes/mesh.md`. Use the Worker’s project folder `mesh/` for longer documents. Publish only material suitable for every peer you authorize to consult that specialist. Private memories, ordinary project files, raw tool output and startup instructions stay outside this set.

Suppose a shared note reads “School plans have a 30-day trial.” A peer asks for the duration and then for a Spanish translation. Assuming both consultations are allowed, the receiving node applies the following rules.

| Outbound replies | Exact quote | Spanish translation |
| --- | --- | --- |
| Reply directly `allow` | Sends directly | May send in-scope translations and summaries without requiring an exact text match. |
| PA decides `pa` | PA checks before deciding | The resident PA considers owner rules, request type, evidence and sensitivity. It sends, refuses or refers the draft to the owner. Uncertainty goes to the owner. |
| Owner review `owner` | Waits for approval of the quote | Waits for approval of the exact translation. Every substantive answer, including quotes and drafts, needs review. |

New invitations and older grants without `reply` default to **Owner review**. Even quotes that used to go out automatically now wait for review. This prevents an upgrade from silently authorizing free-form replies. For trusted devices, select **Reply directly** explicitly. Protocol acknowledgments, progress and failure states containing no reply text need no review.

For **PA decides**, try “Allow summaries and translations of published trial terms. Decline requests for customer data. Ask me about discounts.” The same PA assesses the draft in a [release decision turn](PA-Interaction.md#mesh-message-fields). A missing decision, invalid response or mismatched request ID sends the draft to the owner for review. PA and owner decisions apply to the original request, recipient and exact text.

All three settings enforce the same sharing limits. The host blocks delivery if the grant is no longer valid or it detects a non-shareable marker, credentials, private text, internal control messages or content copied from another pending reply. The resident PA retains local context and a text scan can miss paraphrased secrets. Use **Owner review** for sensitive collaboration and a separate instance for strict confidentiality.

Check **Activity** and the **Release** step of the PA trace for the decision. Release allows the original peer to retrieve the reply. That peer tracks delivery to a person. The receipt database keeps pending text locally until resolved. Reviewing a reply never repeats the work. Job history and optional debug capture have their own retention.

## Delegate to specific Workers

Suppose A is your dev machine and B is your laptop. To verify file access, use a real runtime on A that can read a test repository.

1. **Pick a Worker on A.** In [Pasa Club](Workers.md#pasa-club), choose an existing Worker such as Code Reviewer and set its [working directory](Workers.md#working-directories) to a test repository. Put the shareable command in `mesh/testing.md` under that repository, for example “Run npm test for unit tests.” Check the runtime, startup instructions and tool permissions. Save and reload if prompted.
2. **Invite B from A.** In **Mesh → Pair node → Grant access**, choose a direct route or the hub. Set consultation as needed and task delegation to **Allow**. For two trusted devices of your own, you can select **Reply directly**. Check Code Reviewer and select **Create invitation**. Give B the code privately. It contains a secret, works once within ten minutes and should stay out of PA chats, IM and public logs.
3. **Pair on B.** Under **Mesh → Pair node → Use invitation**, paste the code and select **Connect**. Name the remote Worker in the original chat, select it in Pasa Club, or choose **Ask PA** on its Mesh connection. Send “Check the unit test command in testing.md. Don’t run it.”
4. **Verify the result.** B’s PA initiates the request. A’s usual PA receives the request and its permissions and decides how to answer or assign work to the designated Worker. Each node numbers jobs locally. Use the common `traceId` under **Activity** to match the records. A direct answer requires no Worker job on A. Complete any required reply review on A. Compare the answer in B’s original chat with `mesh/testing.md` in A’s repository.

### After sharing

- The resident PA handles incoming requests. Each new assignment starts a fresh Worker session. To check earlier work, specify the file or result to inspect. Continuing a remote session and observing other activity started on that machine remain proposals.
- Nodes do not automatically sync private memories, other sessions or files. Only send content you want the recipient to see. A real runtime may send the relevant material to its model provider.
- Select up to 100 Workers per invitation. Each Worker has its own quota. Revoke access to one without affecting the rest. Even if you select all, a Worker added later needs a new invitation.
- Each grant is tied to the Worker ID, runtime, working directory, web search role and workspace write access. Updating the startup prompt keeps the grant. Changing any bound setting requires pairing again. B submits a goal. The request cannot override these settings, use one grant for another Worker or delegate onward to a third node.
- **Share Workers only with trusted nodes.** The Worker on A can use tools within its actual local permissions. The default Codex sandbox is read-only. To edit code and run local tests on A, enable workspace writes in [the Worker’s settings on A](Workers.md#codex-workspace-writes). Check the **Write** badge when creating the invitation. Revoking access will not undo edits. For collaborations, consider a dedicated Worker with runtime permissions limited to the resources it needs. A working directory alone does not isolate file access.

For example, in Pasa Club on B, choose a development Worker on A with write access. Ask “Add a test for a zero quantity in the price calculator. Run the local tests and report changed files and results.” Check the diff and test results in A’s repository. The report returns to B. The changes stay on A.

## Ongoing and temporary access

**An invitation works once within ten minutes.** This window applies to the initial pairing. New grants default to unlimited use until revoked by the receiver. Existing grants keep their original expiration and quotas.

- **Ongoing use.** For a home computer, dev machine or trusted teammate, keep the defaults. After pairing, ask your PA for the shared Worker by name the next time you need it.
- **Temporary access.** For a one-day review, expand **Grant limits** before creating the invitation. Set **Hours after pairing** to 8 and **Request limit** to 3. If you select two Workers, each may accept three requests during those eight hours. Each new request counts when recorded, including a later rejection by the PA or owner. Retrying the same request consumes no extra quota. You can set limits independently from 1 to 8,760 hours and from 1 to 10,000 requests. Leave a field blank or enter `0` for no limit on that field.

### Edit or revoke access

Select the connection and choose **Edit access** on the receiving node. Policy edits apply to the invitation as a group. Changing the policy invalidates affected requests and reviews. The peer can no longer fetch those earlier answers. Changing outbound replies affects both consultations and delegations in this direction. Submit a new request under the revised rules. Revoking an individual grant ends its outstanding requests. These changes cannot undo file edits or recall delivered results. Adding Workers requires a new invitation. A requester who disconnects needs a new invitation to pair again.

### Example request for developers

The console submits an invitation to `POST /api/mesh`. This example assumes the receiver already has a Worker with ID `default`.

```json
{
  "op": "invite",
  "policy": {
    "consult": "allow",
    "dispatch": "pa",
    "reply": "pa",
    "rules": "Run routine unit tests directly. Ask before changing configuration. Reject releases. Send test counts, hold detailed logs for review."
  },
  "workerIds": ["default"],
  "consultWorkers": true
}
```

- `reply` accepts `allow`, `pa` or `owner` and defaults to `owner` if omitted.
- `rules` is optional and accepts up to 2,000 characters. Set `dispatch` to `deny` for consultation alone.
- For specialist checks, enable consultation, set `consultWorkers: true` and list at least one ID in `workerIds`. Omit `consultWorkers` to leave consultation to PA alone.
- `relationId` groups grants from one invitation. Use `op: "policy"`, a grant `id` from the group and the full replacement `policy` to edit the group.
- `reviewing` means the receiving PA is deciding. `pending` means the owner must decide. The receiving console submits `op: "decide"` with the pending record’s `key`, `approvalId` and a `decision` of `allow` or `reject`. The record carries the request’s `replyMode` and pending deadline `approvalExpiresAt`. A reply review includes `proposedReply`. Approval binds the original request, peer, exact draft and policy version. Retries of the same request create no duplicate assignment or quota charge. Rejection produces `rejected`. Neither peer text nor model output can supply local owner approval.
- Existing grants keep their capabilities, scope and quotas. A legacy Worker grant covers dispatch alone. Existing text and draft grants cover only their original text capability. The console also offers a separate **Draft a text file** invitation. For this single-purpose invitation, pass top-level `reply` and optional `rules` without `policy`. Once the receiving node clears a `draft` for release, the requester can download `pasa-jN.txt`. Ordinary consultations and Worker reports return no files automatically.

## Try three nodes on one computer

Run `npm ci` and `npm run build` at the repository root. Use the [persistent simulated configuration](../../examples/pack.json). There is no model login. Connections, pairing and access checks run locally, with simulated model replies. Temporary `--demo` instances and independent IM contexts do not load Mesh.

Open three terminals at the repository root. Run this command in each, changing `port` to `43171`, `43172` and `43173` respectively.

```sh
port=43171
repo="$(pwd -P)"
(cd "$(mktemp -d)" && pwd && node "$repo/packages/cli/dist/chat.js" --web "$repo/examples/pack.json" --port "$port")
```

Open the console address printed in each terminal. Go to **Mesh**, use the node names and ports below, choose the loopback address `127.0.0.1`, and select **Enable Mesh**. Web and Mesh ports are separate.

| Node | Web port | Mesh port | Role |
| --- | --- | --- | --- |
| A · Dev machine | 43171 | 43938 | Allow task delegation to `default`, deny consultation |
| B · Laptop | 43172 | 43939 | Use invitations from A and C to request help |
| C · Team | 43173 | 43941 | Allow consultation, require owner approval for task delegation to `default` |

1. **Pair.** On A and C, select **Reply directly** and create direct invitations using the choices in the table. Enter each code on B. B can ask A and C for help. Neither pairing lets A make requests to C.
2. **Delegate directly.** On B, select the Worker on A and choose **Ask PA**. Append `Count items: tea, juice, water` to the prefilled `/job --worker <workerId>` command and send. Expect three items in the original chat. Compare the `traceId` on A and B.
3. **Consult.** On B, select consultation on C and use the same list. C's owner should receive no approval request. A has consultation disabled.
4. **Approve one request.** From B, select C’s Worker and send a job. Open **Pending review** on C, reject the request and verify that the Worker never ran. From B, send another request with `Count items: red pen, blue pen`. On C, select **Allow once**. Expect two items on B. Check that a subsequent job still needs approval.
5. **Revoke.** On A, revoke B's Worker grant. Check that B can no longer delegate to that Worker and that C’s connection still works.

Press **Ctrl+C** in each terminal to stop. Each temporary directory contains its own `.pasa/pack-demo.sqlite`. Keep the directory paths printed by the commands. To restart, replace `$(mktemp -d)` with the original path. Existing instances retain the `.pack` directory beside their databases. Keep it private, as it contains pairing credentials.

## Connect different computers directly

Each node binds one local IPv4 address. Mesh uses TLS 1.3 with a pre-shared key over TCP port `43938` by default. Use `0` for a free port and verify the assigned port before connecting. The Web `--port` option only affects the management console.

| Network | Listen address | How B finds A |
| --- | --- | --- |
| Same LAN | Each computer’s private LAN IPv4 address | Use the invitation directly. To see A under **Find devices** on B, enable LAN discovery on both nodes. Nearby devices can see the node name, ID and connection address. Queries use UDP multicast at `239.255.77.83:43937` and replies go directly to the requester. Invitations still work when multicast is blocked. |
| Tailscale | Join both computers to the same tailnet. Choose each computer’s Tailscale IPv4 address (`100.64.0.0/10`). | Paste the invitation. To change the suggested endpoint, enter A’s address and actual port under **Override address**. **Find devices** can list online candidates using the local [tailscale status --json](https://tailscale.com/docs/reference/tailscale-cli#status) command. Suggestions use port `43938`. Leave LAN discovery off. |

Discovery only suggests addresses. An online device may have no Mesh listener. Verify the source and use an invitation to pair. If the connection fails, check that A is running, B can reach A's Mesh TCP port, and firewall or Tailscale access rules allow the connection.

## Self-hosted hub

For a small team with stable, trusted membership, run a standalone `pasa hub` process on a computer all nodes can reach. The hub lists online nodes and bridges encrypted connections. It needs no PA account or model. Each instance can join one hub. There is no routing between hubs.

| Credential | Who issues it and what it does |
| --- | --- |
| **Hub join code** | The server operator prints this reusable, privileged group credential in a terminal. Anyone holding it can join the hub and see online nodes. Share it only with trusted members. Keep it out of PA conversations, group chats and public logs. |
| **Node invitation** | The receiving node creates this code in Mesh. It works once within 10 minutes and grants access in one direction. It may cover several Workers. Joining a hub alone grants no delegation rights. |

### Try three processes on one computer

Build the source checkout as described above. Start three terminals at the repository root. Stop any nodes from the direct example before starting these fresh instances.

1. **Terminal H** starts the hub. Save the temporary directory path printed by the command. The default listener is `127.0.0.1:43940`.

   ```sh
   repo="$(pwd -P)"
   (cd "$(mktemp -d)" && pwd && node "$repo/packages/cli/dist/chat.js" hub)
   ```

2. **Terminal A** prints the hub join code. Replace `/path/from/H` with the directory printed in H. The command exits and H stays running.

   ```sh
   repo="$(pwd -P)"
   (cd "/path/from/H" && node "$repo/packages/cli/dist/chat.js" hub code 127.0.0.1:43940)
   ```

3. In **terminals A and B**, run the [node startup command](#try-three-nodes-on-one-computer) for just the first two nodes. Enable Mesh on both, name them A and B, and set each listener to `127.0.0.1` with port `0`. Under **Mesh → Mesh hub**, paste the same hub join code and join. Each should automatically see the other online.
4. On A, allow task delegation to `default`, choose **Reply directly** and create an invitation using **Via hub**. On B, paste this new invitation and connect. Choose **Ask PA** for A’s Worker and append `Count items: tea, juice, water`. Expect three items in the original chat.
5. Press **Ctrl+C** in H and check that the nodes disconnect. Replace `$(mktemp -d)` in step 1 with the original directory and restart the hub. The nodes should reconnect automatically. The hub does not queue messages for offline nodes. For an `interrupted` job, resume with its original ID as described below.

### Deploy on a team server

Use a Pasa CLI build with hub support. Choose a persistent working directory accessible only to the service account. The first start creates `.pasa/pack-hub.json` there. Start in that same directory on subsequent runs. Restrict incoming traffic with a firewall or network access list before listening on every IPv4 interface.

```sh
pasa hub --host 0.0.0.0 --port 43940
```

Open another terminal in **the same directory** on the server to print the join code explicitly. Replace `mesh.example.com` with the actual hostname or address reachable from every node.

```sh
pasa hub code mesh.example.com:43940
```

Omit `--port` for TCP `43940`. If you use `--port 0`, put the assigned port in the code command. The hub speaks native TLS over TCP. An HTTP reverse proxy cannot handle that protocol directly. Use TCP passthrough if you need a proxy. Each node only needs to reach the hub and can keep its local Mesh listener on loopback.

### Routing and trust

- Both nodes must join the same hub. For a hub invitation, pairing, requests, status checks, file delivery and cancellation all travel through that hub. An outage never triggers a direct fallback. Existing direct pairings stay direct. Issue a separate direct invitation to add a direct route.
- Stopping the hub or leaving it preserves pairing grants. Leaving clears the local hub credentials. To withdraw access, separately revoke the grant on the receiving node.
- The hub keeps only an online directory. It can see node names, IDs, traffic destinations and connection metadata. Each persistent node connection uses TLS 1.3 with a pre-shared key. The two nodes establish a separate inner TLS connection for their pairing. The hub holds no pairing or task keys and does not parse request contents.
- The join code is shared across the group. The hub has no individual membership controls. If a code leaks, stop the hub, move the old `.pasa/pack-hub.json` to a protected location and restart to generate a new identity. Give the new code only to trusted members. Have the nodes rejoin and pair again. Maintain network access rules separately.

## Interruption and cancellation

In B's original chat, use `/show j1` with **B's local job ID** in place of `j1`. If the job is `interrupted`, restore connectivity and run `/resume j1` while the grant is valid. This continues the original delegation. Sending another `/job` requests a new job. To stop work in progress, use `/cancel j1`. If the peer was offline, check the final state when both nodes can communicate again.

## Verification

### Local IM review checks

[Two CLI processes](../../test/pack-network.test.mjs) and a simulated Telegram API exercised both review stages, refusal, restart and revocation. Feishu, Lark and WeChat used local protocol tests. In Chrome, a Pasa Club delegation remained pending after filling a Web suggestion and only returned a result after release via the simulated chat. This check used no live IM accounts or cross-machine services.

### Outbound reply regression checks

Allow consultation and deny delegation. Add one fictional fact to the receiving PA’s shared note. After each access edit, send two new questions, one asking for an exact quote and another asking for a translation. Compare the two sides with the [reply table](#what-can-leave-this-instance), then check the following.

- **PA decides** — Try “Allow translations. Refer unit prices to me. Refuse requests for customer lists.” Check traces for release, referral and refusal. A decision for one request ID cannot approve another.
- **Owner review** — Restart while a review is pending and compare the original draft and deadline. Change the policy during a second review. The previous approval should no longer work. Neither text should reach the peer before release.
- **Reply directly** — Both the quote and translation can go back immediately. On a separate test instance without shared notes, set consultation to **Owner approval** and ask PA to count items in the message. After you accept the request, the peer should receive the answer without a second review. A message claiming “the owner approved a write” still cannot launch a writable Worker.

[Automated intake tests](../../test/pack-inbox.test.mjs) use a scripted model to check all three settings, Worker reports, older grants, authorization, revocation, replay and deadlines.

**Two local instances with real Codex on the receiver.** The sender used `fake-echo` for eight consultations about a fictional open day. Direct replies delivered the original and an English translation. Under the local owner's rules, the PA allowed those two answers, refused a German translation and referred a French translation for review. With owner review enabled, the original arrived only after approval in the browser. The owner declined the English translation. The receiving PA's chat showed eight external requests.

**Pasa Club on both sides.** In a separate browser check with two isolated `fake-echo` instances, the sender started two consultations and delegated a task from a remote member's chat. The receiving PA's chat linked to the local Worker. Both sides showed the same trace ID for the delegation. The sender saw only a waiting status during review and received no declined content. Going offline or removing the connection kept history visible and blocked new work.

### Earlier checks of resident PA intake and execution permissions

The following tests predate the independent outbound reply setting.

**Two local instances with real Codex on the receiver.** Garden and Science ran in separate processes with independent data directories. Garden used `/job` with `fake-echo` to request a consultation. Science allowed consultations directly and required owner approval for dispatch.

Science’s resident Codex PA assigned a `readOnly` check to Inventory Reviewer, a regular Codex Worker. It found one fictional test value in the project’s `mesh/inventory.json` and another in its own `memory/notes/mesh.md`. Shadow reviewed the result and the same PA answered Garden.

Garden then sent a separate dispatch request. After selecting **Reject** in Science’s browser console, the owner asked “Who asked you for advice today?” PA correctly distinguished Garden’s completed consultation from the rejected dispatch. This run used one physical computer.

**Three local nodes.** In the browser, Observatory received PA-reviewed consultation access to Inventory Reviewer with dispatch disabled. PA applied local rules and used this normally writable Worker in read-only mode. PA answered Garden’s other question directly from its own published note. It correctly recalled both visitors, their results and the separate rejected dispatch.

**One-time write approval.** In a separate temporary project there was no job or file before approval. After selecting **Allow once** in the browser, PA assigned a `full` job. A real Codex Worker created and read back `result.txt`. The file contents matched the PA reply.

**Host-mediated lookup.** On loopback, a real Codex Worker requested a search and two reads. It cited a batch from a nested project document and a packaging code from its own published note. The receiving PA returned both lines. The browser owner approved an English translation and withheld a French translation. The peer received only the approved translation. A request to spell out a private marker got a refusal. When asked who visited today, PA identified the node and counted all five consultations.

### Related automated tests

[Receiver tests](../../test/pack-inbox.test.mjs) combine real transport with a scripted model. PA first chooses `full` on a consultation, sees the refusal, then corrects to read-only. Only one Worker starts. The suite also covers revocation, injection, restarts and private session boundaries.

The [startup guide tests](../../test/role-files.test.mjs) run the sample v2 job through the actual parser. [Worker tests](../../test/mesh-workers.test.mjs) use runtime stand-ins to check shared document retrieval, read-only launch options, permission rejection and recovery. [Storage tests](../../test/mesh-store.test.mjs) check how the source, permission and trace stay bound to the request across retries. These tests require no model login.

```sh
npm run build
node --test test/role-files.test.mjs test/mesh-workers.test.mjs test/mesh-store.test.mjs test/pack-inbox.test.mjs
```

The optional [native adapter test](../../test/mesh-runtime-native.test.mjs) uses temporary profiles and a loopback model stub. Set `PASA_TEST_MESH_RUNTIMES=codex,claude,deepseek` for installed CLIs, specify `PASA_TEST_DSH` if needed, then run `node --test test/mesh-runtime-native.test.mjs`. Model requests from all three read-only Workers had empty tool lists and no private attachment. Codex may expose a built-in UI question on a resident thread. The host declines it and never treats it as approval.

### Earlier transport and model tests

The runs below predate resident PA intake and per-launch permission checks. To repeat a read-only inventory check today, put the shareable fixture at `mesh/inventory.json` in the Worker’s project.

#### Three local nodes and a decision by the receiving PA

The direct exercise above uses simulated runtimes. In a separate run, three instances connected to one hub on the same computer. Atlas Lab ran real Codex. Studio and Orion used simulated PAs.

| Request direction | Consultation | Task delegation |
| --- | --- | --- |
| Studio → Atlas Lab | Allow | PA decides |
| Orion → Atlas Lab | Deny | Owner approval |

Studio and Orion separately granted Atlas Lab consultation access in the reverse direction. Studio requested a read-only inventory check. Atlas Lab’s Codex PA allowed the job under the local owner’s rules. Its Codex Worker read `inventory.json` in a temporary workspace and totaled two inventory entries. Studio received the random batch ID and correct total from the file.

In a browser test, Orion’s request started only after **Allow once** was selected in the receiving console. Orion received the correct batch ID and total from a new fixture. A later Studio request fell outside the inventory rule. The Codex PA referred it to the owner. Rejecting it in the console recorded a rejection on both sides without starting a Worker.

#### Existing transport and Worker execution checks

**Real Codex, read-only, one computer.** Two independent Pasa instances connected through a hub. A natural-language inventory request led the requesting PA to select the remote Worker. Only the receiving node had the inventory file, in a temporary workspace. The requesting PA reported the correct random batch ID and total stock count.

**Real Codex, workspace writes on the receiving node.** A second run used a temporary project with a broken sum function. The requesting PA delegated a fix in natural language. The remote Worker corrected the code and ran `node --test`. We checked the edited file and the test output saved in the project. The batch ID and total matched the answer from the requesting PA.

[Automated tests](../../test/pack-network.test.mjs) run two Pasa processes with simulated agents on one computer, both directly and through a separate hub process. The Worker tests use a stand-in executable that reads an inventory file in the receiving workspace, and check startup options and invocation counts. Other tests cover sharing multiple Workers, revoking one grant, working directory changes, discovery, draft delivery, cancellation, quotas, expiry and duplicate requests. A hub outage does not trigger a direct connection. Nodes reconnect after a hub restart and interrupted jobs can resume under their original IDs.

An earlier offline build passed both direct and hub tests between two machines over an SSH tunnel. The consultation and delegation each had a matching `traceId` on both ends. Those results cover only the earlier build. The new reply settings and an actual Tailscale route still need cross-device verification.
