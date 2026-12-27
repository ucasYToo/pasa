# Switch runtimes for PA and Workers

[简体中文](../Runtimes.md) · **English**

Sign in to the runtime's local app, then run one of these commands at the repository root. The selected runtime receives your messages, explicitly saved memory and job content. Choose a directory you are comfortable letting it read.

```sh
npm start -- examples/codex.json
npm start -- examples/claude.json
npm start -- examples/deepseek.json
```

Each Kernel enables one provider of `pasa.runtime`. The primary runtime defaults to the startup template. Change it under **Settings → Workspace & runtime**. Use the directory picker to browse or create folders on the Pasa host, confirm the directory, save and reload. In [Pasa Club](Workers.md) you can assign other runtimes to individual members. The host starts separate child Kernels as needed. Each example has its own SQLite file. To recover a job, keep its original configuration, directory, account and local runtime session history.

## Models and reasoning effort

Click the PA, Shadow or Worker avatar in Club and select the runtime, model and reasoning effort in settings. Save, then reload to apply. All three roles can use different models on the same runtime. An empty selection leaves the setting to the startup template or runtime. Resuming a session may retain a previous value. Set the effort explicitly when it matters.

- When Shadow or a Worker follows PA, it inherits PA's model and effort. You can override just the effort. Selecting another model defaults to that model's own effort setting.
- Switching runtimes clears the previous plugin's options. A temporary reassignment to another runtime applies to that job alone and preserves the member's settings.
- Local plugins supply the choices. Opening settings queries metadata without submitting a model request. The catalog doesn't guarantee availability or quota on your account. A plugin can offer a labeled preset list if discovery is unavailable.

| Plugin | Source of choices | How the runtime receives them |
| --- | --- | --- |
| Codex | Paginated app-server `model/list` with effort choices per model | `model` and `effort` on `turn/start` for first and resumed turns |
| Claude Code | CLI SDK initialization response, plus custom model IDs | `--model` and `--effort` |
| DeepSeek Harness | Local SDK configuration descriptors, plus custom model IDs | `model` and `reasoningEffort` on `initialize`. Changes restart the process and resume the session. |

Third-party plugins can use [withRuntimeModels](../../packages/types/src/runtime.ts) to expose `models.list(config)` and `models.validate(selection)` before startup. The first returns the catalog. The second synchronously validates the plugin's options. The host selects the plugin from the registry. The console reads only the catalog from `GET /api/models?runtime=<runtime-id>`. Core passes optional `model` and `effort` strings to `open` and `resume`. Each plugin handles its provider's protocol. [Debug traces](Debug.md) show the selection for each request.

## Configuration

Follow the startup template to retain its executable, account route and arguments. Explicitly selecting Codex, Claude Code or DeepSeek Harness uses the built-in adapter's launch defaults, including the desktop account for DeepSeek. The template's command and credentials stay with the template. Leave the directory blank for the template or runtime default. Future inputs and explicit memory may go to the selected provider. Model-side history doesn't migrate between runtimes.

For custom launch parameters, edit the runtime plugin entry in the startup template. This example sets the main Claude Code session directory. Even if `writer` inherits Claude Code from PA, it defaults to `./demo-workspace/workers/writer`. See [Worker directories](Workers.md#working-directories).

```json
{ "id": "runtime-claude", "config": { "cwd": "./demo-workspace" } }
```

`cwd` defaults to the directory where you launched Pasa. All three plugins accept an executable name or path as `command`. Shell commands with arguments are invalid. Each plugin's `config` accepts optional `model` and `effort` values. The runtimes manage credentials, so you can leave them out of the project configuration.

| Plugin | Invocation | PA and Workers |
| --- | --- | --- |
| `runtime-codex` | Codex app-server | Independent threads. Read-only by default. You can [enable workspace writes](Workers.md#codex-workspace-writes) for an individual Codex Worker. |
| `runtime-claude` | Claude Code with `--print --output-format stream-json` | PA can disable tools. Workers request only Read, Glob and Grep. |
| `runtime-deepseek` | DeepSeek Harness with `dsh --profile sdk` | PA can disable tools. Workers request read, read_image, glob and grep with the read-only preset. |

### Codex

PA and Shadow each hold a session in the same app-server. Pasa releases their sessions when switching sessions or stopping the service. If a thread being resumed explicitly reports another writer, the plugin may try `thread/fork` once before submitting the turn. On success it continues from the forked history and saves the new thread ID. The original thread remains intact. The branches then evolve independently. Workers, requests already submitted and other errors never trigger an automatic fork.

### Claude Code

The adapter runs `claude` from PATH by default. It sends messages on standard input and uses `--session-id` and `--resume` for continuity. Each turn reapplies host instructions and uses safe mode with restrictions on MCP and slash commands. Only a successful, complete `result` for the current session counts as a final answer. Check `claude --help` if your version lacks an option. See the [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference).

### DeepSeek Harness

On macOS, Pasa first looks for `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`. Otherwise it resolves `dsh` on PATH. You can override this with `command`. The adapter uses the [Harness SDK JSON-RPC protocol](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md) without requiring the Python SDK. The [standard SDK profile](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/sdk-app/README.md) reuses the local login and read-only preset.

- With a signed-in desktop app, the plugin defaults to `deepseek-account`.
- When `DEEPSEEK_API_KEY` is set, the plugin defaults to `deepseek-official`. To use an API key stored in Harness, set `"provider": "deepseek-official"` explicitly. See [Harness provider configuration](https://deepseek-harness.github.io/deepseek-harness/en/guide/providers).
- The default model is `deepseek-flash`. Keep any custom `DSH_HOME` path unchanged for recovery.
- A temporary plugin configuration limits tools, disables the session log uploader and injects system instructions. Pasa cleans up temporary files afterward. The adapter extracts answers only from model text blocks in the current turn's `assistant/message` and checks `turn/end` and `session/wait`. Tool results and reasoning blocks never enter PA's control protocol.

Both subprocess plugins probe the command with `--version`. The first real request checks login, quota and connectivity. Claude Code launches a process for each turn. Harness keeps a resident process for each of PA and Shadow, launching Workers per job. Runtimes may retain raw session history for resumption. Pasa's standard traces capture tool phases and reported statistics, excluding raw command output. Claude Code reports usage per turn and Harness per model message. Cache counts are separate. Missing costs stay unknown. A forced shutdown before the runtime saves state can prevent recovery.

## Local verification

The following checks ran in isolated temporary directories with Claude Code 2.1.355 and DeepSeek Harness Desktop 0.3.0-rc.5. They used those versions' default built-in tools. Other versions and custom configurations may differ.

1. PA replied with a specified word. After closing the subprocess and resuming by the original session ID, it recalled the word.
2. A natural-language CLI request asked a background Worker to read a synthetic file. A second chat message immediately followed. Both runtimes returned a job ID, answered the second message and delivered the correct file contents without exposing control blocks.
3. Both traces showed Worker tool starts, completions and model usage. Neither trace table contained the test marker from the file. Claude Code reported a cost. Harness omitted it.
4. A local mock model inspected requests from the real Harness. Tool-free mode supplied an empty list, and the Worker exposed only the four read-only tools listed above. Cloud verification used a desktop account. Billing with a real API key remains untested.

Offline tests cover the shared contract, duplicate session opens, cancellation and shutdown, failures, truncation and filtering of untrusted or stale output. They require no login or model calls.

```sh
npm run build
node --test test/m2-runtimes.test.mjs
```
