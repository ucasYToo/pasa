# Pasa v0.1.1 release notes

[简体中文](../Release-Notes-0.1.1.md) · **English** · [npm](https://www.npmjs.com/package/pasa-cli/v/0.1.1) · [GitHub Release](https://github.com/ucasYToo/pasa/releases/tag/v0.1.1)

## Password login for the Web console

The default `pasa --web` still listens on this computer only. Add `--password` to require a console password. For a trusted private network or VPN, run the following on the host.

```sh
pasa --web --host 0.0.0.0 --password
```

Enter at least 12 characters at the hidden prompt. Open the host’s private IP address on port 4173. Everyone with the password has full console access. Sign out from the top bar to disconnect that browser session without stopping Pasa.

HTTP sends passwords and cookies in clear text. For internet access, use [an HTTPS reverse proxy](Reference.md#remote-console) and keep the service port private. For [start at login](Autostart.md), use `--password-file` so the login item can reference a file without storing the password.

## Find work and follow results

- **Overview** links interrupted jobs to their records for review. Open a recent message or go directly to its trace.
- **Tasks** returns you to the PA chat after submission so you can see a follow-up question or assignment. Failed submissions keep the draft.
- **Pasa Club** shows runtimes alongside members. Filter active sessions and unread results, or look up a job by `#12` or `j12`.
- **Quick search** finds settings, Workers and jobs with ⌘K or Ctrl+K. Switching languages warns you about unsaved edits.

## Upgrade

Wait for active work to finish and stop the running instance. On macOS or Linux with Node.js 22.13+ and npm 10+, run the following commands.

```sh
npm install --global pasa-cli@0.1.1
pasa --version
```

Restart in the same working directory with the same profile and access flags. To try an isolated simulated task, run `pasa --demo`. See [offline installation](Reference.md#offline-installation) and [backup and rollback](Release.md#back-up-and-roll-back).

[Previous release · v0.1.0](Release-Notes-0.1.0.md)
