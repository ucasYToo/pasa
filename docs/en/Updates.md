# Update Pasa with npm

[简体中文](../Updates.md) · **English**

Both the npm release and locally built archives use the package name `pasa-cli`. The installed command is `pasa`. Pasa does not contact a public update registry by default. When running from source via `npm run web`, `npm start` or a command linked to the workspace, you can inspect the current version. These commands leave source files intact and skip automatic online updates.

## Install locally

Use macOS or Linux, Node.js 22.13+ and npm 10+. These examples use a separate writable global npm prefix to preserve existing system commands. If you installed the private `@pasa/cli` test package, choose an empty prefix for `pasa-cli`. The older installation does not migrate automatically. The internal workspace package keeps its name, `@pasa/cli`.

Install the release from your chosen npm registry.

```sh
prefix="$HOME/.local/pasa"
npm install --global --ignore-scripts --prefix "$prefix" pasa-cli
"$prefix/bin/pasa" --version
```

Alternatively, build a local archive from the repository root and install it offline.

```sh
npm ci
npm run pack:local
prefix="$HOME/.local/pasa"
npm install --offline --ignore-scripts --global --prefix "$prefix" .pasa/releases/pasa-cli-0.1.1.tgz
"$prefix/bin/pasa" --version
```

Use the filename printed by the packaging command. The version comes from the root `package.json`, which also accepts optional `pasaReleaseNotes`. The package includes the compiled CLI, runtime dependencies, console and example templates. It excludes working directories, databases, memory and private documents.

Start the service in a separate working directory. For existing instances, keep their original directories and configurations. Avoid running inside the installation directory or storing data there. This example uses the offline echo to check the UI. Only one process should use a given database at a time.

```sh
mkdir -p "$HOME/pasa-home"
cd "$HOME/pasa-home"
"$prefix/bin/pasa" --web "$prefix/lib/node_modules/pasa-cli/examples/local.json"
```

## Choose an update mode

To enable checks, set `PASA_UPDATE_REGISTRY` to a trusted npm-compatible registry base URL in the service's launch environment. Pasa reads it only at startup. Leave it empty if you have no trusted source. All instances sharing a global installation use the new version on their next launch.

Choose a mode under **Settings → Service & accounts**, or use the primary instance's Web chat, CLI or shared IM. With a model that supports self-management, say “Automatically install stable Pasa updates from now on” or “Ask me before updating.” Pasa saves the mode per instance and registry. Switching registries defaults to checking and notifying again.

| Command | Behavior |
| --- | --- |
| `/update` | Inspect the running version, mode and check or installation result. |
| `/update check` | Check immediately. In automatic mode, continue with installation if an update is available. |
| `/update install 0.1.1` | Install once. Replace the sample version with the one you just checked. |
| `/update mode notify` | Default. Check daily. Shadow assesses new releases and PA asks when an update looks worthwhile. |
| `/update mode auto` | Grant ongoing permission to install compatible stable releases, including eligible major versions. |
| `/update mode off` | Disable background checks. Manual checks and installation remain available. |

Startup checks the last poll time. The normal interval is about 24 hours. On error the service retries after about an hour. Automatic checks deduplicate notices by version. On the first automatic patrol after an upgrade, Shadow also considers whether any new capability merits a recommendation. Conversational management uses PA's `manage` action and returns the receipt to the originating conversation. Web uses the same service through `updates` in `GET /api/state` and same-origin `POST /api/updates`.

## Registry and activation

- Use HTTPS. Loopback testing allows HTTP. Provide `GET <base>/pasa-cli/latest`. The response must include `name` equal to `pasa-cli`, `pasaDistribution` equal to 1, a stable `version`, `engines.node`, an absolute same-origin `dist.tarball` URL and `dist.integrity` (`sha512-` plus a Base64 digest). `pasaReleaseNotes` is optional. Pasa currently ignores npm login credentials and won't follow redirects.
- Pasa rechecks the version and digest before installation and verifies the downloaded file. Integrity checks detect changes. Publisher trust still depends on the registry. Use only a source authorized to distribute code to this machine.
- The host installs offline in a temporary directory with npm lifecycle scripts disabled, checks the distribution marker and runs the new `pasa --version`. On success it keeps the old version and switches installation directories. A failed download, check or trial leaves the old installation in place. A directory switch error triggers a recovery attempt.
- Running services and page assets keep using the old version. Wait for work to finish, stop the service and restart with the same command. Refreshing the browser or reloading settings leaves the process unchanged. Run `/update` to confirm the active version. Installation checks exclude live model and messaging connectivity.

## Manual rollback

If the new version has trouble starting, stop all services sharing the installation. The following example saves the current version separately and restores 0.1.0. Verify backup version and directories before running it. Remove the registry before restarting to avoid another automatic install. Backups cover program files only. Back up important instance data separately.

```sh
prefix="$HOME/.local/pasa"
modules="$prefix/lib/node_modules"
current="$modules/pasa-cli"
old="$modules/.pasa-backup-0.1.0"
saved="$modules/.pasa-saved-$(date +%s)"
test -d "$old" && test ! -e "$saved" && mv "$current" "$saved" &&
  { mv "$old" "$current" || mv "$saved" "$current"; }
unset PASA_UPDATE_REGISTRY
"$prefix/bin/pasa" --version
```

## Offline regression tests

Run `npm run build` and `node --test test/npm-*.test.mjs test/web-updates.test.mjs` from the repository root. Tests install two real versions under a temporary npm prefix using a loopback registry. They check corrupted packages, version substitution, automatic installs, chat management, page and process versions, backups and restart recovery. They use simulated models and publish nothing.
