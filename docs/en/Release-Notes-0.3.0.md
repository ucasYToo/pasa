# Pasa v0.3.0 · Webhooks for your primary agent

**English** · [简体中文](../Release-Notes-0.3.0.md) · [npm](https://www.npmjs.com/package/pasa-cli/v/0.3.0) · [GitHub Release](https://github.com/ucasYToo/pasa/releases/tag/v0.3.0)

When GitHub Actions fails, your primary agent can review the event, ask a read-only Worker to check a troubleshooting guide and send the next step to your chosen chat.

## Try it

1. Run `pasa --web`. Ask PA “Create a GitHub Actions webhook called CI. Review failures and notify only Web.” You can also open **Tasks → Webhook → New**.
2. Copy the URL and collect the secret once from the console. **Send test event** runs the saved instructions with synthetic data. Follow the event ID in **Recent events** and open the PA trace.
3. Use the [Webhook guide](Webhooks.md) to try a signed request locally or configure a single HTTPS callback. The GitHub preset accepts only completed failures and does not download build logs.

## Other ways to use it

- Send an authenticated empty POST to run a fixed prompt. Enable dynamic input to add external `prompt` or `data`. The sender cannot select a Worker or notification target.
- Create, inspect, test, edit, pause, enable, rotate or delete webhooks in chat. Secrets stay in the console and local webhook database. Protect your instance and its backups.
- HTTP `202` acknowledges receipt. In a persistent instance, Pasa recovers unfinished events and deduplicates deliveries across restarts. Generic clients should supply an `Idempotency-Key`. Follow PA’s answer to verify the outcome.

Release checks use loopback HTTP, synthetic GitHub deliveries and simulated agents. Verify your own HTTPS endpoint and IM delivery separately.

## Upgrade

Let running tasks finish, stop Pasa and back up the instance directory. With Node.js 22.13+ and npm 10+, run `npm install -g pasa-cli@0.3.0`. Start Pasa from the same directory with your usual options. The update creates no public listener or configured webhook.

Earlier releases · [v0.2.0](Release-Notes-0.2.0.md) · [v0.1.1](Release-Notes-0.1.1.md) · [v0.1.0](Release-Notes-0.1.0.md)
