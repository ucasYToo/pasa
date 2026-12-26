# Proactive Shadow file watches

[简体中文](../Goals.md) · **English**

`shadow-goals` can monitor changes entirely offline. Choose a UTF-8 text file in a workspace and one keyword. The plugin compares matching lines over time and records evidence. It calls PA's notification callback only when relevant content changes. These deterministic text rules cannot infer why something changed, detect semantic equivalence or verify external facts.

## Track a release

Create an editable test file named `release.md` in the workspace with one line, `stable 1.0`. Start Pasa with a local configuration that enables `shadow-goals`.

1. Send `/watch release.md stable` and note the returned goal ID. This example uses `g1`. Existing content establishes a baseline.
2. Add `nightly 1.1` on a new line. Wait for polling or send `/check`. The research history records an ordinary change and PA stays quiet.
3. Change the first line to `stable 1.1`. The next check marks this important even though one line still matches. The record includes the reason, detection time, before and after fingerprints and up to three matching line numbers.
4. Pause with `/pause g1` and re-enable with `/follow g1`. Resuming establishes a fresh baseline from current content. Use `/unwatch g1` to revoke the watch and delete the local goal and its research history. Messages already delivered or in flight cannot be recalled.

## Plugin configuration

Add this entry to `plugins`. Every option is optional. The workspace and delivery target bind on first use. Use separate database paths for different workspaces and different users.

```json
{
  "id": "shadow-goals",
  "config": {
    "workspace": ".",
    "path": ".pasa/goals.sqlite",
    "intervalMs": 5000,
    "cooldownMs": 60000,
    "dailyBudget": 20
  }
}
```

| Option | Behavior |
| --- | --- |
| `workspace` | Defaults to the process working directory. Watch targets must be relative paths to regular files. Symlinks, paths outside the workspace and files over 1 MiB are rejected. The database binds to the first workspace. |
| `path` | Separate SQLite database for goals, fingerprints, findings and pending delivery. Tests can use `:memory:`. |
| `intervalMs` | Check at startup and periodically thereafter. Zero selects manual checks only. Polling ends when Pasa exits. |
| `cooldownMs` | Pause reads for that goal after an important finding. Compare the latest version when the cooldown ends. |
| `dailyBudget` | Maximum findings per goal per day, including ordinary changes. Resets at midnight UTC. Zero stops new records. |

Without goals the plugin reads no workspace files. It scans no directories, makes no network requests and calls no models. It compares file content in memory. The database keeps paths, keywords, fingerprints, match counts, line numbers and conclusions. Keep secrets out of paths and keywords because an important finding may pass both to PA.

## Comparison and delivery

- Keywords match case-insensitive substrings. Matching lines are trimmed and sorted with duplicates preserved. Moving lines or editing unrelated text stays quiet. Adding, removing or changing a matching line triggers a notification.
- Unchanged content, changes that disappear between polls and versions superseded during cooldown or budget exhaustion get no separate record. An unreadable source retains its last valid baseline. Comparison resumes when the file becomes readable.
- The host obtains the service via `goalsKey` and calls `start(notify)` once. Use `list()` and `history(goalId?)` to inspect goals, decisions, evidence and delivery state. `check()` handles pending deliveries and returns new findings. Concurrent checks coalesce. Manual checks follow the same budget and cooldown.
- Both ordinary and important changes emit one `findingEvent` so the host can trace Shadow's research. Events carry only the finding ID, trace ID and importance flag. Paths, keywords and original content are excluded. Redelivery after restart doesn't emit another finding.
- The baseline and finding commit in one transaction. Ordinary findings are `silent`. Important ones move from `pending` to `sent`. A failed callback retries on the next check. Pausing cancels pending notifications. A crash after a successful callback but before saving its status may duplicate delivery. The host can deduplicate by stable finding ID.

Run `npm run build` and `node --test test/m2-goals.test.mjs` to verify file changes, per-goal deduplication, polling, restart redelivery and revocation in temporary directories.
