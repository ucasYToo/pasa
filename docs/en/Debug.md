# Inspect turn inputs and outputs in the trace

[简体中文](../Debug.md) · **English**

Open [Settings → Workspace and runtime](http://127.0.0.1:4173/#settings) on the local machine and enable **Debug mode**. The switch is off by default and saves immediately. With a persistent job database, Pasa keeps recording new PA, Shadow, and Worker turns even if you close the browser or restart the service. This includes startup, IM messages, scheduled tasks, and heartbeats.

## Follow a message in Pasa Club

1. Expand a model row in the [PA trace](http://127.0.0.1:4173/#pa/trace). The initial reply, the answer after consulting Shadow, and the delivery after a Worker report each have their own input and output. Select **All sessions** to find turns from a previous session.
2. In [Shadow chat](http://127.0.0.1:4173/#shadow-agent), click **Trace** on a message to jump to that turn and expand it. Use **Processed turns only** to hide copies that did not trigger inference. You can also expand runtime turns directly in Shadow's trace. With debugging enabled, opening Shadow chat after a restart replays retained observations on demand. The view shows only the source, original message, observations, and notes from that shift. If the body is unavailable, the original time, processing status, and trace link remain. Replay never triggers inference, writes, or notifications.
3. Open **Trace** in a Worker session and click **Turn N**. Inspect each attempt separately after an interruption or recovery. Use **Technical events** or [global search](http://127.0.0.1:4173/#traces) to find related steps by job, session, or runtime across roles.

Roles working on the same request share a `traceId`. Each runtime call has its own `spanId`. Expanding a row loads only that call's contents. Model usage rows also point to their enclosing runtime turn.

## What a turn shows

- **Runtime parameters** show the model and reasoning effort requested by the plugin. Unspecified values stay unspecified. A turn resumed from a fork of an earlier session is marked so you can investigate using the current session ID.
- **Original message and host additions** appear separately. Expand **Raw input** to see the complete text or click **Copy raw input**. Older formats appear verbatim.
- **System instructions** include the role definition, system knowledge, and applicable protocol. If the adapter reports its combined instructions, you can also see any restrictions it added. A resident runtime may load instructions once at session start and reuse them.
- **Turn input** is the formatted text actually submitted, including the source and any memory, job numbers, or internal events supplied for this turn. A runtime with session-level instructions may receive turn-specific output requirements at the end of an internal event. On resume, the runtime manages previous conversation history and any memories that Pasa has not supplied again.
- **Final output** includes the trailing control block before parsing. Native structured responses appear as JSON. If the runtime only streams text and finishes normally, the view shows the joined text. Failed or interrupted turns retain the recorded input without stitching unconfirmed fragments into an answer. After a successful runtime response, check the dispatch and delivery steps in the trace for the actual outcome.

Debug mode captures the exchange between Pasa and the runtime. Provider-internal requests, additional prompts, compressed context, and hidden reasoning remain invisible. Pasa does not separately capture raw tool arguments or results. You can copy each section independently.

## Scope and retention

- The switch and records live in this instance's SQLite job database. Turning the switch off stops new recordings and lets existing recordings finish. Turning it back on does not recover earlier inputs. With `:memory:`, both settings and records disappear when the process exits.
- Records expire **7 × 24 hours** after the start of each turn and immediately become unreadable. Cleanup runs at startup and every minute while the service is running, even when debugging is off. Records that expire during downtime are deleted at the next startup. Within the retention window, Pasa imposes no additional count or text-length cutoff.
- **Debug bodies are stored locally in plaintext.** They may contain messages, memory, work material, and job results. Pasa attempts to mask and flag common credentials but cannot recognize all sensitive information. Enable debugging only in a trusted local environment and keep the management port private. Regular traces, status responses, and IM messages do not include debug records. Jobs, memory, chat, and the runtime's own history follow separate retention rules.

## Local API and verification

The `debug` field of `GET /api/state` exposes only `enabled` and `persistent`. The local same-origin page posts JSON to `POST /api/debug`.

| Action | Request body | Response |
| --- | --- | --- |
| Set the switch | `{"action":"set","enabled":true}` | Current switch and persistence status |
| Replay a Shadow observation | `{"action":"observation","traceId":"…","spanId":"…"}` | Display fields for that observation, only while debugging is enabled. Returns `{"turn":null}` if no match is found |
| Read one turn | `{"action":"read","traceId":"…","spanId":"…"}` | `{"turn":{…}}`, or `{"turn":null}` if the turn was never recorded or has expired |

Run `npm run build` followed by `node --test test/{club-debug,debug-store,club-trace,shadow-chat,shadow-view}.test.mjs`. The tests use isolated temporary databases to cover restarts, expiry, long inputs, independent Workers, read-only chat, and navigation across roles.
