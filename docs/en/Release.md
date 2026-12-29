# Release checks

[简体中文](../Release.md) · **English**

Pasa uses the [MIT license](../../LICENSE). Only the standalone `pasa-cli` archive is published. The root and all workspaces stay private on npm. The commands below run locally and do not publish.

## Verify the package

Use macOS or Linux, Node.js 22.13+, npm 10+ and the system `tar`. At the repository root, install locked dependencies with `npm ci`. That initial install may need network access. Once dependencies are available, both checks below can run offline.

```sh
npm test
npm run check:release
```

`npm test` covers workspace builds, type checks and tests. The second command runs [check-release.mjs](../../scripts/check-release.mjs) against the complete package. A failed step exits with a nonzero status.

1. Build the full CLI archive with `pack:local` in a temporary directory. Inspect the tar inventory for regular files only, rejecting duplicate paths, hidden files, source files, databases and paths outside the allowlist. Verify runtime dependencies, examples, package name, root version, Node and npm requirements, private and distribution markers and executable entry point. Scan for common private-key, token and personal home-path patterns. Pattern checks have false positives and blind spots, so review the release manually too.
2. Use a temporary HOME, npm configuration and separate global prefix to install with `--offline --ignore-scripts`. Run the installed `pasa --version`. Ask PA to delegate one synthetic job with `fake-stream`, exit and start another CLI process to read its SQLite result with `/show j1`.
3. Verify English and Chinese startup help. Check the installed demo profile before running `pasa --demo`. Start the installed Web console with `fake-echo`, an in-memory database and an ephemeral loopback port. Check the state endpoint, home page, stylesheets, scripts, all three avatar atlases and favicons. Send one list-counting task in each language and verify PA delivers both simulated results without internal envelopes or control blocks. Compare HTTP assets byte for byte with local files. Load the packaged language module and verify the English default, Chinese selection and switch back to English. Layout and browser interactions still need separate testing.
4. Run the installed CLI with a temporary on-disk profile and password. Exercise fixed, dynamic and GitHub [Webhooks](Webhooks.md) over HTTP. Verify ignored and invalid events, the PA and Shadow flow, a read-only Worker, saved delivery, secret rotation and replay after restarting.
5. Stop the temporary Web service and clean up its installation and data. Look for `Local release check passed`. The check uses synthetic profiles and needs no real model, login, IM or update source. Existing global installations and regular service ports stay untouched.

To keep a local archive, run `npm run pack:local` separately and inspect the archive, for example with `tar -tzf .pasa/releases/pasa-cli-0.1.1.tgz`. Use the actual filename printed by the command. See [updates](Updates.md) for offline installation and upgrade rehearsals. Rebuild and repeat the checks after changing the version.

## From installation to first delivery

Use a fresh working directory and browser profile with a signed-in Codex. Follow [local installation](Updates.md#install-locally), starting the timer at the npm install command. In the empty directory run `"$prefix/bin/pasa" --web --port 0`. Open the printed URL and start [setup in chat](Setup.md) from Overview. Send the drafts for previewing setup, adding the reviewer and trying a first task. Check membership before and after creation. The draft should create no job until you send it. Check for exactly one job. Its trace should show PA delegating, the reviewer working, Shadow reviewing and PA returning the corrected total of 20. Stop the timer at that reply. Aim for less than ten minutes. Finish setup, press Ctrl+C and start again. Check that the guide stays finished and the Worker and job result remain. This exercise uses real account quota and runs separately from automated checks.

## Release checklist

- Verify the target repository, package name, publisher and license. Review redistribution terms for dependencies, images and other assets. Check the [third-party notices](../../THIRD-PARTY-NOTICES.txt) for bundled `semver` and `qrcode-generator`.
- Review the files and history intended for publication, archive contents, examples, release notes and screenshots. Exclude private design drafts, internal material, real conversations and identities, credentials, databases, settings, debug records and workspace data. Review repository publication and package distribution separately.
- Walk through the installed package in a fresh browser profile. Check the English default, switch to Chinese and reload. Try a simulated job, then connect one real runtime. Preview and apply the recommended setup, verify existing members are intact, finish onboarding and restart. Settings should persist and onboarding should stay finished.
- With dedicated test users on macOS and Linux, enable [start at login](Autostart.md) and log back in. Without opening a terminal, verify that a single instance runs with its history, runtime and test channels available. Disable it and log back in to check that it stays off. Disable the login item before moving or uninstalling the package. Temporary directory tests cannot validate a real login environment.
- Use dedicated accounts to verify [each IM platform](IM.md), including login, incoming and outgoing messages, multiple bots per platform, delayed delivery, reconnects, retries and proactive notification limits. Automated tests use simulated platforms. Test real runtimes, resumption and tool restrictions on the release candidate itself. Existing [runtime checks](Runtimes.md#local-verification) cover development builds.
- Once the trusted registry and update permissions are settled, test the actual registry, integrity metadata, post-upgrade health and rollback. Existing update tests use a loopback registry. Keep `PASA_UPDATE_REGISTRY` unset without a trusted source.

## Back up and roll back

1. Before upgrading, record `pasa --version`, the launch command, working directory, configuration and npm prefix. Let active jobs finish and stop services sharing that installation. Keep a known-good package and a separate instance data backup. Include the job database with SQLite sidecar files, the adjacent `.webhooks.sqlite` file with Webhook credentials and pending events, independent connection and watch databases, `.settings.json`, the adjacent `.wechat/` credential directory and custom configurations. Protect backups as sensitive data.
2. After verifying the upgrade, restart with the original working directory and configuration. Check `/update`, job history, memory, recipients and schedules. Refreshing Web or reloading settings leaves the running service version unchanged.
3. To roll back, stop the services, remove `PASA_UPDATE_REGISTRY` from the launch environment and follow [manual rollback](Updates.md#manual-rollback) to restore the program backup. Save a copy of the current data first. The program backup covers executable files and resources only. If the previous version cannot read the newer data, test the pre-upgrade copy in a separate directory before restoring it. Reconcile later jobs and notifications before restoring a snapshot to avoid lost work or duplicate deliveries.

## Distribution

Run `npm run check:release -- --release .pasa/releases/public` in a clean checkout to retain the verified public package. This uses `pack:release`, which omits the npm private marker and sets public access. Both builds check the MIT license, notices and package README. Inspect the archive with `npm publish <archive> --dry-run --ignore-scripts`.

The [release workflow](../../.github/workflows/release.yml) publishes `pasa-cli` through [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/). Bind the package to GitHub repository `ucasYToo/pasa` and workflow file `release.yml`, leave the environment blank and allow `npm publish`. Keep account 2FA enabled. GitHub needs no stored npm token. Changes to the workflow file on `main` run tests, a packaging rehearsal and an OIDC check only.

1. With explicit release authorization, commit and push the reviewed changes to `main`. Match the versions in the root `package.json` and `package-lock.json` and prepare release notes in both languages.
2. Create and push a new stable `vX.Y.Z` tag on that commit. **Pushing the tag triggers public distribution.** The tag must match the root version and point to a commit in the history of `main`. No manual digest or local publish is needed.
3. Check [Actions](https://github.com/ucasYToo/pasa/actions/workflows/release.yml). The workflow runs the tests again, verifies the standalone archive, publishes that file with OIDC and downloads it from npm to check its SHA-256 before attaching it and `SHA256SUMS` to the GitHub release. If interrupted after publishing, choose **Re-run failed jobs** to reuse the original build. An existing version must match the archive byte for byte.

See release notes for [0.3.0](Release-Notes-0.3.0.md), [0.2.0](Release-Notes-0.2.0.md), [0.1.1](Release-Notes-0.1.1.md) and [0.1.0](Release-Notes-0.1.0.md).
