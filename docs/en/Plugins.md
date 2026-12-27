# Develop and use Pasa plugins

[简体中文](../Plugins.md) · **English**

To translate the console, [import a JSON language pack](Languages.md). The browser handles it without any Kernel setup.

Add a small feature to a local host with two plugins. Every two completed runtime turns, print a count. The host can query the total at any time, and the reporter can still read the final value during shutdown. The example runs the real Kernel, Core, and event system with a simulated model runtime. It needs no account, network, database, or IM connection.

## Run the example

Work from the root of a source checkout with Node.js 22.13+ and npm 10+. On a fresh checkout, install the workspace dependencies once with `npm ci`. Then run this command offline.

```sh
npm run build --silent && node examples/plugins/run.mjs
```

The default profile produces this output.

```text
Started: runtime-fake-echo -> core -> example-counter -> example-reporter
Milestone: 2
Completed turns: 3
Final total: 3
```

The [profile](../../examples/plugins/profile.json) deliberately lists consumers first. The Kernel follows dependencies, starting the runtime and Core before the counter and reporter. The second turn triggers an event. After the third turn the host queries the counter service directly. The reporter prints the final line during cleanup while its upstream counter is still available.

Try changing only the sample profile and rerun `node examples/plugins/run.mjs`.

- Change `every` from 2 to 1 for a `Milestone` on each turn. Setting it to 0 fails configuration validation before any plugin starts.
- Replace `runtime-fake-echo` with `runtime-fake-stream`. The latter emits multiple text chunks per turn. The total is still 3. Both provide `pasa.runtime`, so enable only one in a given Kernel.
- Add `"enabled": false` to `example-reporter`. The host still reads the total, but milestones and the shutdown report disappear.

## How the two plugins work

Open [counter.mjs](../../examples/plugins/counter.mjs). It uses JavaScript with type annotations and runs directly in Node. The [declaration file](../../examples/plugins/counter.d.mts) lets TypeScript hosts import it. When writing a TypeScript plugin, define the equivalent contracts in a shared module and import them in consumers.

```ts
import { createServiceKey, defineEvent } from "@pasa/types";

export const counterKey = createServiceKey<{ read(): number }>("example.completed-turns");
export const milestone = defineEvent<{ completed: number }>("example.turn-milestone", 1);
```

**The counter** declares a dependency on `pasa.session` in `requires.services` so the [Core session service](../../packages/core/src/session.ts) is ready first. During `setup` it exposes a read-only query with `ctx.provide(counterKey, …)` and subscribes to runtime events with `ctx.on(sessionEvent, …)`. Only a terminal `completed` increments the count. At the configured interval, `await ctx.emit(milestone, { completed })` sends only the cumulative number. State lives in the closure for this activation. It contains no message text and starts fresh on restart.

**The reporter** obtains the service through `ctx.get(counterKey)` and receives notifications with `ctx.on(milestone, …)`. It depends on a compatible service version. You can replace the implementation while keeping the service and event contracts. With `createReporter(write)` the host chooses where output goes. Tests can collect lines in an array.

This metric counts completed runtime turns in the current Kernel. One user request may involve several turns. Separate Worker child Kernels have their own event buses. The count cannot establish model calls, successful jobs, or charges. For cross-role investigation, use [execution traces](Execution-Trace.md).

## Connect a plugin to your host

See [run.mjs](../../examples/plugins/run.mjs) for a complete host. Built-in and third-party plugins use the same [plugin contract](../../packages/types/src/plugin.ts). There are two integration steps.

1. **Register statically.** The host imports trusted plugin objects and passes them to `new Kernel(catalog, options)`. This defines what can be enabled. Use `requiredPlugins` to specify plugins that the host requires to be enabled and non-optional.
2. **Enable in configuration.** Select plugins in the `plugins` array of a `schemaVersion: 1` profile. Each `id` must match a manifest. Entries default to enabled and required. Set `enabled: false` to skip one or `optional: true` to allow certain setup failures. Call `await kernel.start(profile)` and inspect `activePlugins` and `skippedPlugins`. While running, use `kernel.get(key)` to access services. Always `await kernel.stop()` in a `finally` block.

If you maintain a Pasa source checkout and want these two plugins in both the interactive CLI and Web host, add this static import to [chat.ts](../../packages/cli/src/chat.ts).

```ts
import { counterPlugin, createReporter } from "../../../examples/plugins/counter.mjs";
```

Add `counterPlugin, createReporter(console.error)` to the existing `catalog` array in that file. Keep the original entries. Writing to stderr keeps the example output out of the CLI's chat stream. Copy [local.json](../../examples/local.json) to `examples/local-with-counter.json` and append the following two objects to its existing `plugins` array. Do not nest the array.

```json
[
  { "id": "example-counter", "config": { "every": 2 } },
  { "id": "example-reporter" }
]
```

Launch your build with `npm start -- examples/local-with-counter.json` or `npm run web -- examples/local-with-counter.json`. Counts appear in the terminal and start over on reload. For a distributed build, place the plugin in a module the host actually builds and packages. The current local npm archive excludes the repository's plugin example directory.

The standalone demo requires no CLI edits. Its profile includes only Core, a simulated runtime, and the two custom plugins. A full PA host also requires `assistant` and supporting services. The [single-turn demo](../../packages/cli/src/index.ts) has a separate catalog. Pasa does not dynamically load plugins by path or package name. Changing JSON alone cannot install code. In-process plugins run with host privileges. Run only trusted code.

## Contracts and failure handling

- **Versions and dependencies.** Each `manifest.id` must be unique in the catalog. `version` and the values in `provides` are concrete SemVer versions. `apiVersion` is a compatibility range. The current plugin API is `1.0.0`. Use `requires.services` for service version ranges. Use `requires.plugins` for plugin version ranges only when a specific implementation is necessary. Depending on a plugin alone does not grant access to its services. Each service can have only one enabled provider.
- **Configuration and registration.** `definePlugin` uses `schema.parse` to validate and convert configuration. Keep parsing free of external side effects. A plugin with no schema cannot accept `config`. Missing providers, conflicts, incompatible versions, cycles, and invalid settings block startup even for optional plugins. Register services only in `setup` and supply every service declared in the manifest. Plugins can read declared service dependencies and services they have registered themselves.
- **Events and cleanup.** Events route by name and integer schema version. Types help during development. Validate external data before emitting it. `emit` awaits handlers in subscription order and aggregates errors. A slow or failing listener affects its publisher. `on` returns an idempotent unsubscribe function. Register `onDispose` as soon as you acquire each resource. Plugins unload in reverse startup order. Each plugin loses its subscriptions first, runs cleanup in reverse registration order, then unregisters services. Plugins must finish their own in-flight handlers. Old JavaScript references are not automatically invalidated, so the example's `read()` checks for closure.
- **Rollback.** If an optional plugin's `setup` fails and cleanup succeeds, it appears in `skippedPlugins`. Optional dependents are skipped too. A failed required plugin, a skipped dependency of a required plugin, or failed rollback of an optional plugin triggers full rollback. Stop the Kernel before restarting it. Individual plugins cannot currently be hot-swapped.

## Tests and next steps

```sh
node --test test/plugin-example.test.mjs test/kernel.test.mjs test/runtime.test.mjs
```

The [example tests](../../test/plugin-example.test.mjs) run the documented entry point, switch between two simulated runtimes, and check cancellation, subscription cleanup, invalid configuration, missing dependencies, reverse rollback, and restart. See also the [Kernel tests](../../test/kernel.test.mjs). For a runtime adapter, reuse [testRuntimeProvider](../../packages/testkit/src/index.ts) to verify advertised capabilities, terminal events, interruption, and resume.

Use the corresponding service for application extensions. For example, an approval policy can provide a [JobExecutor](../../packages/types/src/state.ts), enforce policy in `execute`, and replace the existing executor in that Kernel. Only PA can initiate new Worker jobs. Event listeners must never bypass PA by writing jobs directly to storage.

## Mesh admission, launch and outbound checks

A custom host can pass a `policy` when creating the [Mesh plugin](../../packages/pack/src/index.ts). For example, a node offering expert advice might reject all dispatch requests and permit only read-only verification.

```ts
import { packPlugin, type AccessPolicy } from "@pasa/pack";

const policy: AccessPolicy = {
  admit: request => request.source.kind === "consult",
  launch: plan => plan.permission === "readOnly",
  outbound: message => !message.text.includes("TEAM-ONLY"),
};

const mesh = packPlugin({ directory: "./mesh-state", policy });
```

All three callbacks are optional and return a boolean synchronously. `admit(request: MeshRequest)` checks the verified origin and request type on intake, owner approval and resubmission after interruption. `launch(plan: JobSubmission, request: MeshRequest)` compares the PA’s proposed job against the original request. It runs immediately before execution, including when resuming interrupted work. Keep checks repeatable and perform billing or notifications elsewhere.

`outbound(message)` can further restrict a task or reply. The read-only argument carries `kind` (`goal` or `reply`), `capability`, `nodeId`, `grantId`, `requestId`, `traceId` and `text`. The host checks on submission, resubmission, delivery and replay. Exceptions or any return other than `true` block transmission. Do not log the text. Built-in checks for credentials and explicit no-share markers still apply.

Only `true` lets normal processing continue. Each callback can narrow [existing permissions](Mesh.md#permission-for-each-launch). None can replace owner approval, restore revoked access or enable writes. Base decisions on the verified `source.nodeId` and `source.kind`. Peer names and request text do not establish identity. `request.policy.reply` carries the receiver’s [outbound reply setting](Mesh.md#what-can-leave-this-instance). An `allow` value permits a direct reply within scope and grants no admission or execution rights. The CLI does not load policy plugins dynamically.

### Implementing a read-only specialist

The [Worker executor](../../packages/executor-workers/src/mesh.ts) accepts one JSON lookup from each completed assistant response. It never parses tool requests from user text, documents or partial output. For example, the Worker may return `{"meshTool":"search","query":"trial"}` followed by `{"meshTool":"read","path":"mesh/school.md","line":1}` in the next turn. Host-published paths are virtual keys. The selector never treats them as file system paths.

A runtime must support fresh sessions with no native tools or ambient project context. The host rejects unsupported configurations. At execution time the host binds `checkMeshRead()` for live authorization and `onMeshRead(path,text,firstLine)` to attest the complete published lines actually read. Call the latter only from trusted host code after an authorized read. Marking a search result, model response or private file as published breaks the release boundary. No evidence survives into a new request. See [release review](Mesh.md#what-can-leave-this-instance).

## Declaring a new runtime's workspace layout

Define the layout once in the runtime plugin. Pass it to `withRuntimeModels(plugin, models, workspace)` and expose the same `workspace` on the service registered with `ctx.provide(runtimeProviderKey, …)`. The static declaration can be read without starting a model. A live provider can override its own defaults.

```ts
import type { RuntimeWorkspaceLayout } from "@pasa/types";

const workspace = {
  entry: "STUDIO.md",
  skillRoots: [".studio/skills", ".agents/skills"],
  discovery: "native",
  instructionField: "systemPrompt",
} as const satisfies RuntimeWorkspaceLayout;
```

- `entry` names a single file inside a role directory. List compatible relative folders in `skillRoots` in priority order. Projects use the first one. Role directories can reuse a compatible copy. Skills live at `<folder>/<skill-name>/SKILL.md` with the YAML front matter delimiter on the first line.
- `discovery` describes whether managed sessions support native skill discovery. `instructionField` describes the runtime's instruction parameter. The adapter still implements the actual mapping. The host supplies role instructions directly so a model can use them without file tools.
- Without a layout the host uses `AGENTS.md` and creates no skill directories. Register new adapters explicitly in your host. A name in a configuration file alone cannot load code.

See the [layout tests](../../test/runtime-layout.test.mjs), [role file tests](../../test/role-files.test.mjs) and [startup and handoff guide](Daily-Memory.md).
