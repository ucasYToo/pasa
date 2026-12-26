# Start Pasa at login

[简体中文](../Autostart.md) · **English**

Go to **Settings → Service & accounts** and turn on **Start Pasa at login**. The default is off. This setting applies to the current OS account and Pasa profile. At the next login, Pasa starts its local Web service in the background with the same configuration. You can close the terminal.

If your PA supports self-management, you can also say “Start Pasa when I log in to this computer” or “Turn off start at login.” Turning the switch on leaves the current process running without starting a second copy. Turn it off to cancel future automatic starts. The current service will keep running. The setting controls login startup only. It does not configure unattended system boot or automatic recovery after a crash.

## Stop the current instance

Click the power button in the Web console’s top bar or choose **Settings → Service & accounts → Stop Pasa** and confirm. On a console without password login, you can also run `pasa stop` for the default port 4173 or `pasa stop --port 4175` using the actual Web port. Closing the browser tab leaves the service running. For a CLI or IM instance without a Web listener, press Ctrl+C in its terminal.

Stopping affects only the selected instance’s current run. It disconnects IM, pauses schedules and Shadow checks, and may interrupt active tasks. If start at login remains on, Pasa starts again at the next login. To prevent that, turn off start at login before stopping the service.

## Before you enable it

For a [password-protected console](Reference.md#remote-console), launch with `--password-file PATH`. Only the path and access flags are saved. Prompted passwords and environment secrets disable registration. Before changing the bind address, HTTPS origin or password file path, disable the old login item using its original launch settings, then register the new one.

A fixed port such as `--port 4175` is saved with the login item. Turn startup off and on again to register a new port. With `--port 0`, the OS selects a port for this run. The login switch is unavailable and persistent data is retained.

- Start Pasa from the working directory and configuration you intend to keep. For a source checkout, keep the compiled files. For an npm installation, keep the original install location. At login the service uses the absolute Node executable and the stable `packages/cli/dist/chat.js --web <absolute-config-path>` entry with the original working directory. This also applies if you enable it from the interactive CLI.
- The login item stores only the necessary paths, arguments and PATH. It does not copy terminal secrets, tokens or the rest of your environment. IM and model credentials that depend on environment variables must be available in the login service environment. Check channel connections after login if you configured credentials only in your shell.
- Each profile gets a single entry, even if you enable it repeatedly. Give separate instances distinct databases and ports. Temporary in-memory profiles cannot be restored. Turn off startup before moving Node, Pasa, the working directory or the configuration file, then enable it again after the move.

## Platforms and troubleshooting

| Platform | Current user's login item | When it starts |
| --- | --- | --- |
| macOS | `~/Library/LaunchAgents/io.pasa.web.<profile-id>.plist` | launchd loads it at login. Allow background items in System Settings if blocked |
| Linux | `$XDG_CONFIG_HOME/systemd/user/pasa-web-<profile-id>.service` and a matching link in `default.target.wants/`. The configuration directory defaults to `~/.config` | Requires a systemd user manager and takes effect when it next starts. If the manager stays active after logout, logging in again will not retrigger startup |
| Other systems | No login item written | Shown as unavailable in Settings |

After your next login, open the same console address and check the runtime and channel status on Overview. The switch reflects the registration on disk. It cannot verify whether the OS launched Pasa successfully. If Pasa did not start, check the installation, working directory, configuration path, port and database lock.

Pasa identifies a profile by its local settings file path. It removes only its own unchanged entries for that profile. If another file uses the same name, a link points elsewhere or an item was edited manually, the console reports a conflict and preserves the original. Review the affected files first.

For Linux paths with spaces, quotes or special characters, see the [systemd command line rules](https://man7.org/linux/man-pages/man5/systemd.service.5.html) and [working directory and environment rules](https://man7.org/linux/man-pages/man5/systemd.exec.5.html).

## Console API

Read `autostart` in `GET /api/state` for `platform`, `supported`, `enabled` and, when unavailable, `reason`. Same-origin `POST /api/autostart` accepts only the JSON object `{"enabled":true}` or `{"enabled":false}`. It reads registration back after each change. Callers cannot supply a command, path or environment.
