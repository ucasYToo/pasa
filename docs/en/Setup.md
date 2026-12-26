# Set up Pasa in chat

[简体中文](../Setup.md) · **English**

Web starts in English. Choose **中文** in the header to switch to Chinese or **EN** to switch back. The browser remembers your choice. Names, messages, memories and instructions keep their original language. The [English team](../../examples/team-en.json) and [Chinese team](../../examples/team.json) templates use separate databases. Keep your existing launch command to change only the display language.

Open the arrow beside the language switch to [import a language pack](Languages.md). A new instance defaults to an English greeting. PA can follow the language you use in chat, your startup instructions and remembered preferences.

## First conversation

Sign in to a [runtime](Runtimes.md) on the host. For example, run `npm ci` and then `npm run web -- examples/codex.json` at the repository root. Open the local URL printed by the terminal and choose **Pasa Club → Pasa → Chat**. You can also use a connected IM with shared context. The offline simulator only demonstrates task flow.

1. Tell PA “Call me Sam. Keep it casual and lead with the answer.” You can also get straight to work. Say “Finish setup” to skip the guide. Your choice survives a restart. Say “Restart onboarding” to return.
2. Ask “What setup do you recommend?” to preview the suggestion. “Apply the recommended setup” adds a reviewer who checks drafts and plans using PA's runtime. The new reviewer gets the Snoozy avatar with the Nightfall outfit. An existing `reviewer` keeps its role. Your default Worker, current schedules and connections stay unchanged.
3. After creating the reviewer, select **Try a first task**. Read the draft announcement and send it or substitute a task of your own. PA delegates the check, receives the Worker result and Shadow review, and brings you the correction. The sample says 12 plus 8 is 25. The total should be 20.
4. Optionally ask “Have Shadow summarize active jobs at 9 every weekday morning.” Try “Move it to 9:30” or “Pause it.” Check the rule ID and time in the receipt or under [Tasks](Schedules.md). Suggested replies fill an editable draft.

## What you can ask PA to change

| Try saying | What happens |
| --- | --- |
| “Add an editor to check facts and phrasing.” | New Workers inherit PA's runtime. Role instructions apply on the next turn |
| “Give my reviewer the Snoozy avatar with the Engineer outfit.” | The [portrait](Crew-Art.md) changes immediately. History remains intact |
| “Use Codex for my reviewer and change the workspace to my project folder.” | Provide the actual directory on the host. Choose a runtime, model, reasoning effort, folder and timeout. Confirm model availability with a real turn |
| “Have Shadow follow PA and limit proactive alerts to four per day.” | Change verification, monitoring, activity sharing, intervals, timeout, cooldown and budget. [Heartbeats](Schedules.md) have separate schedules |
| “Make the editor my default.” or “Send notifications to Web by default.” | Pick an existing Worker or shared destination |
| “Start at login.” or “Disable debug recording.” | [Autostart](Autostart.md) takes effect at next login. [Debugging](Debug.md) captures complete inputs and outputs for seven days when enabled |
| “Watch release.md for stable” or “Pause g1.” | With [file monitoring](Goals.md) enabled, set a baseline, pause or resume a watch in the authorized workspace |
| “What are my current settings?” | Check active runtimes, team, schedules, destination and pending changes |

The host reads a single management action from PA's trusted final answer. Chat and Web use the same settings service. When a reload is necessary, the host sends a saved receipt first and waits for conversations, jobs and verification to finish. A newer settings revision cancels this automatic reload. Apply that revision separately. Restart an interactive CLI to activate changes to the runtime environment. Verify the active settings and trace. See [the management protocol](M2.md#manage-in-chat).

Complete initial sign-in, QR scans, credentials, connection identity and isolation, plugin installation and trusted registry selection on the host or in the console. Keep secrets out of chat. People admitted to a shared instance can request configuration changes. Only connect trusted conversations. Isolated connections have no instance management interface. Disabling `allowModelDispatch` also disables chat management.
