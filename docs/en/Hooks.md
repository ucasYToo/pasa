# Enable local session observation

[简体中文](../Hooks.md) · **English**

On macOS or Linux, run Pasa and the tools you want to observe under the same OS account. Start Pasa with a persistent database, for example with `pasa --web`. The temporary `--demo` profile leaves runtime settings untouched. Observation starts off for every runtime.

## Register and verify

1. Open **Settings → Local observation**. Quit DeepSeek Harness (DSH) completely before changing its switch.
2. Turn on the runtime. Pasa registers user-level hooks for **all working directories that use this configuration**. Switch repositories without further setup. Reopen DSH to apply its change.
3. For Codex, open `/hooks` in Codex itself. Check the Pasa commands, paths and instance identifier. Trust only the entries you recognize. **Registration still requires trust in Codex.** Codex skips untrusted commands and may ask you to review changes. Pasa leaves the trust records in `config.toml` untouched.
4. With Pasa running, start a session in each of two different repositories and send a test message in each. Open **Pasa Club → Local sessions**, expand the runtime and find both sessions by folder. Check **Chat** for each prompt and final reply and **Trace** for the steps received. See [collected data, retention and status sharing](Local-Task-Collection.md).

**Upgrading from an older version?** Existing single-folder registrations keep their original scope. Select **Observe all folders** next to a runtime to include other repositories.

## Files affected

Expand **Hook settings files** under the runtime to see the exact paths on this host.

| Runtime | Default location | Custom directory |
| --- | --- | --- |
| [Claude Code](../../packages/observer-hooks/src/claude.ts) | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |
| [Codex](../../packages/observer-hooks/src/codex.ts) | `~/.codex/hooks.json` | `$CODEX_HOME/hooks.json` |
| [DeepSeek Harness](../../packages/observer-hooks/src/dsh.ts) | `~/.dsh/profiles/{desktop,web,headless}/cordis.patch.yml` | `$DSH_HOME/profiles/{desktop,web,headless}/cordis.patch.yml` |

Claude Code and Codex use command hooks. DSH adds a Cordis entry in each of the three profiles and installs a `pasa-observer-*.mjs` module for this instance alongside each patch file. Pasa receives new runtime events only. It never scans repositories or historical session files.

**To disable observation**, quit DSH if applicable and turn off the corresponding switch. Pasa removes this instance's registration, stops listening and hides that runtime's sessions in Club. Existing commands and other instances remain intact. Turning the switch back on covers all working directories. Turn off all switches before uninstalling Pasa. Stopping Pasa alone leaves registrations in place for the next start.

If you still see **Registered · Waiting for events**, check that Pasa and the runtime use the same configuration directory and restart the tool. For Codex, check `/hooks` as well. If registration fails, inspect file formats and write permissions. The adapters stop on unsupported configuration layouts.

## Verification scope

These checks used real CLI binaries with isolated home directories and a local mock model. Other versions and entry points may report different events.

| Tool | Observed events | Scope |
| --- | --- | --- |
| Claude Code 2.1.355 | `-p` emitted session boundaries, the prompt and the final reply | Tools were disabled for this turn |
| Codex 0.180.0-alpha.5.1 | After review in Codex, `codex exec --ephemeral` emitted session boundaries, the prompt, model and tool start/end events and the final reply | The untrusted run emitted no hooks. Interrupt delivery remains untested |
| DSH 0.3.0-rc.5 | `headless` emitted session boundaries, the prompt, model and tool steps, usage and the final reply | Desktop and web registration was verified. Event delivery remains untested there |

Run these fixture tests from the repository root.

```sh
npm run build
node --test test/m2-hooks.test.mjs test/codex-observation.test.mjs test/dsh-observation.test.mjs
```

With the corresponding CLI installed, run each optional check separately. Claude Code and DSH use local mock models. The automated Codex check covers registration, pending review and removal only. Verifying event delivery requires separate review in Codex.

```sh
PASA_TEST_CLAUDE_HOOKS=1 node --test test/claude-native.test.mjs
PASA_TEST_CODEX_HOOKS=1 node --test test/codex-observation.test.mjs
PASA_TEST_DSH_HOOKS=1 node --test test/dsh-observation.test.mjs
```

## Legacy Claude Code launcher

If the launch profile explicitly enables any of `observer-hooks`, `observer-native`, `session-observer` or `shadow-triggers`, the host preserves that plugin selection. The older `observer-hooks` and [temporary launcher](../../packages/observer-hooks/src/launch.ts) track session state only at the exact project root, without the new chat transcript. To migrate, remove the old alias and the legacy observation plugin entries from your local profile copy, restart Pasa and follow the registration steps above.
