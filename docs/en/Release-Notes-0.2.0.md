# Pasa v0.2.0 · Work across devices with Mesh

**English** · [简体中文](../Release-Notes-0.2.0.md)

Ask your primary agent on a laptop to have a Worker on your development machine check project documents. Follow progress and receive the result in the original chat. Teams can offer expert consultations and grant permission to run tasks separately.

## Connect two Pasa instances

Mesh starts disabled. On the receiving node, open **Mesh → Pair node**, grant access and share the one-time invitation privately. Connect over a LAN, Tailscale or a self-hosted hub. Each direction has its own permissions, which you can revoke at any time.

- **Set separate rules for consultations, tasks and outbound replies.** Choose owner approval for incoming consultations and direct replies for answers. One approval covers a simple count or a detailed analysis.
- **Review in a private chat.** Select your WeChat, Feishu, Lark or Telegram chat under **Mesh → Node settings → Approval chat**. Send `/mesh` to verify the chat and see pending requests. You can also review them in the web console.
- **Follow the work in Pasa Club.** Requesters can see remote Workers, their own requests and returned results. The receiving PA’s chat shows incoming requests. Waiting on a peer uses a separate queue so local Workers can keep running.

Read-only Workers can search designated shared notes and project resources. Broader execution requires permission from the receiver and the local Worker configuration. Reserve direct replies for trusted peers. Filters may miss unmarked private information.

## Upgrade

Let tasks finish, stop Pasa and back up your instance data. With Node.js 22.13+ and npm 10+, run `npm install -g pasa-cli@0.2.0` and restart from the same directory with your existing configuration. See the [Mesh guide](https://github.com/ucasYToo/pasa/blob/v0.2.0/docs/en/Mesh.md).
