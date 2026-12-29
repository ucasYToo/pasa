# Webhooks

**English** · [简体中文](../Webhooks.md) · [Reference](Reference.md)

When a build fails, have your primary agent (PA) summarize the failure, check a troubleshooting guide if needed and send the next step to your chosen chat. A webhook can also trigger a saved prompt from any client that can send HTTP POST requests.

## Try one locally

1. Start `pasa --web` in your instance directory. Open **Tasks → Webhook** (`#tasks/webhook`). To try the UI offline, use `pasa --demo`. Its agents are simulated and data disappears on exit.
2. Select **New → Generic POST**. Name it **Build alert** and set the preset prompt to “Tell me the nightly build failed and remind me to check the compile step.” Leave dynamic input off, **PA only** and **Local Web** selected. Choose **Create and enable**.
3. Copy the URL and save the secret immediately. Pasa shows the secret once. Only the ID appears in the URL. Store the secret in the sender’s secret manager. If you lose it, rotate it and update the sender.
4. Select **Send test event**. This queues a real event using the saved recipients. Real runtimes may spend account quota and send IM notifications. This internal test skips HTTP authentication. Use **Sample request** to test the actual endpoint.
5. Match the returned event ID in **Recent events**. Open **Trace** or the job number for details. The PA chat in Pasa Club marks external input as **Webhook**.

### Ask PA to manage it

On a running Web instance with a real PA, try “Create a GitHub Actions webhook called CI. Review failed runs and notify only Web.” Then open **Tasks → Webhook → CI → Reveal secret once**. Do the same after asking PA to rotate the secret. Credentials stay out of chat.

Ask “List my webhooks and their latest status”, “Send one test event to CI”, “Pause CI” or “Enable CI”. PA can also edit, rotate or delete a webhook by name. Choose a distinct name of up to 80 characters. A preset prompt can contain up to 4,000 characters. The self-management skill uses one `manage` action per change, with `op: "webhook"` and `action` set to `list`, `save`, `test`, `disable`, `enable`, `rotate` or `delete`. To switch provider, create a new webhook.

**Changes take effect immediately.** Saving, pausing, enabling, rotating or deleting invalidates queued and in-flight events for that webhook. Previously sent messages cannot be recalled. Rotation keeps the URL and invalidates the old secret. If a destination account or Worker binding changes, check the selection and save it again.

## Generic POST

Send a request to the **exact** copied URL, `POST /webhooks/<id>`. Omit query parameters and trailing slashes. Set `PASA_WEBHOOK_URL` to that URL and supply `PASA_WEBHOOK_SECRET` securely in your environment. Do not put the secret in a URL, prompt, JSON, shell history or logs.

An empty POST triggers the preset. An empty JSON object also works. The example passes the authorization header over standard input.

```sh
printf 'Authorization: Bearer %s\n' "$PASA_WEBHOOK_SECRET" |
  curl -i -X POST "$PASA_WEBHOOK_URL" -H @- -H 'Idempotency-Key: nightly-017'
```

To include event details, enable **Allow prompt and data in the request** and save. The only accepted top-level fields are optional `prompt` (nonblank string, up to 4,000 characters) and `data` (any JSON value). A fixed webhook rejects extra input. Nonempty bodies require UTF-8 JSON and `Content-Type: application/json`. The generic body limit is 16 KiB.

```sh
printf 'Authorization: Bearer %s\n' "$PASA_WEBHOOK_SECRET" |
  curl -i "$PASA_WEBHOOK_URL" -H @- -H 'Idempotency-Key: nightly-018' \
    -H 'Content-Type: application/json' \
    --data '{"prompt":"Compare the failed step with the checklist","data":{"run":18,"step":"compile"}}'
```

For each new event use a new `Idempotency-Key` (1–200 printable ASCII characters without spaces). Retry a delivery with the same key and payload. Without a key, each generic POST creates a separate event.

## GitHub Actions failures

1. Create a **GitHub Actions** webhook. A useful preset is “Report the failed run and branch, check our troubleshooting guide and state which logs would confirm the cause.” To allow this check, choose an eligible local Worker and add a short `mesh/ci.md` in its project directory.
2. To test on loopback first, set `PASA_WEBHOOK_SECRET` and run the Node.js **Sample request**. It signs a synthetic failure for `example/app`. **Send test event** also uses synthetic data.
3. For GitHub delivery, configure the [HTTPS endpoint](#https-for-one-webhook). In the repository webhook settings enter the public HTTPS URL, choose `application/json`, paste the webhook secret into **Secret** and subscribe to [Workflow runs](https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run). Keep TLS verification enabled.

Pasa checks [GitHub’s HMAC-SHA256 signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) in `X-Hub-Signature-256` over the exact raw bytes. The body limit is 1 MiB. Supply `X-GitHub-Event: workflow_run` and a unique `X-GitHub-Delivery`. Only `action=completed` with `workflow_run.conclusion=failure` and a positive numeric run ID enters the queue. Signed pings, successes and unrelated events are ignored before model invocation.

The preset forwards a small selection of run metadata such as repository, workflow name, branch, commit, attempt, URL and run ID. Pasa does not download logs, follow links or rerun the workflow. A failure status alone cannot establish the root cause.

### HTTPS for one webhook

Creating a webhook opens no public port. Keep the Web service on loopback. For a separate public callback on the same machine, run `pasa --web --password` without `--origin`. Use a dedicated HTTPS hostname and forward only the exact POST route. This [Caddy example](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) assumes the default local port. Replace the hostname and the 32-character example ID.

```caddyfile
hooks.example.com {
    @event {
        method POST
        path /webhooks/0123456789abcdef0123456789abcdef
    }
    handle @event {
        reverse_proxy 127.0.0.1:4173 {
            header_up Host 127.0.0.1:4173
        }
    }
    handle {
        respond 404
    }
}
```

Use the HTTPS hostname in the sender’s URL, keeping the path unchanged. Preserve the body and authentication headers, and avoid logging them. Keep `/api/`, the console and port 4173 private. If you already use [a console proxy with `--origin`](Reference.md#remote-console), the upstream Host must instead match that configured origin. Server-to-server clients should omit `Origin`. A supplied Origin must match the expected origin.

## Who can do what

- The local preset stays separate from untrusted external input, including `prompt`. An authenticated event reaches the regular PA and Shadow. It grants no owner privileges, configuration changes or choice of recipients.
- **PA only** is the default. Selecting one Worker permits PA to assign at most one local, read-only task. PA may still reply directly. This path excludes unrestricted tools, writes, public web search, remote delegation and existing Worker sessions.
- The Worker can use host-provided list, search and read operations on its shared note `memory/notes/mesh.md` and eligible documents directly under the project’s `mesh/` folder. Keep them short and suitable for all selected recipients. These resources may also be visible to [Mesh](Mesh.md) peers with access to that Worker.
- Choose at least one recipient. The default is Web. Only eligible shared [IM connections](IM.md) appear. PA delivers the answer to the saved destinations. A `[quiet]` reply stays in Web history. The HTTP caller receives only a receipt. Never send secrets or private logs as input. Real model providers may receive context, and automatic credential checks cannot recognize every sensitive value.

## Receipts, retries and recovery

`202` means Pasa has recorded an event for processing. A typical response is

```json
{"accepted":true,"duplicate":false,"eventId":"0123456789abcdef0123456789abcdef"}
```

**Recent events** shows the latest ten events across webhooks. **Handled by PA** means processing finished. Check PA’s answer and any Worker trace to learn whether the underlying problem was solved.

| Response | Next step |
| --- | --- |
| `200` with `ignored: true` | Check the GitHub event and conclusion. No model started. |
| `202` with `duplicate: true` | Use the original event ID. Pasa queues no additional work. |
| `400`, `413`, `415` | Check JSON, accepted fields, credential-like content, delivery ID, body size and media type. |
| `401`, `403`, `404` | Check the secret or signature, exact URL, Host, enabled state and saved bindings. |
| `409` | A delivery ID was reused with a different payload. Investigate before using a new ID. |
| `429`, `503` | Retry later with the same delivery key. For `429`, honor `Retry-After: 60`. |

Pasa deduplicates deliveries per webhook across restarts. GitHub requests also use a digest of the signed body to catch a replay with a changed delivery header. A webhook accepts up to 30 new events per rolling minute and 16 outstanding events. The instance limits are 120 and 64 respectively. Up to four events can be in progress while PA processes its decisions in order.

Persistent instances keep a SQLite file beside the job database, by default `.pasa/pasa.sqlite.webhooks.sqlite`. Protect this file and its backups. It holds configuration, secrets in plain text, receipts, digests and pending data. Receipt and pending event are written together before acknowledgement. On restart, unfinished entries are rechecked. Recovery reuses a committed job and a saved reply when available. A model call or an interrupted read-only step can run again. Delivery may repeat if a channel receives a message and the host stops before recording the receipt.

Terminal events clear the temporary input and reply fields in the webhook database. Receipt metadata remains for deduplication, even after deletion. Job records, model history and optional [debug recordings](Debug.md) have separate lifetimes. After a failed event, inspect the trace before deliberately sending a new event.

The [release smoke check](../../scripts/webhook-smoke.mjs) uses real loopback HTTP, a simulated runtime and locally signed GitHub fixtures. It exercises authentication, a read-only assignment, delivery, replay after restart and rotation. It does not test a live GitHub repository, your reverse proxy or a real IM account.
