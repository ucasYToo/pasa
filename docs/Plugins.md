# 开发和使用 Pasa 插件

**简体中文** · [English](en/Plugins.md)

只想给控制台添加一种语言？按[语言包指南](Languages.md)导入 JSON 即可，无需接入 Kernel。

用两个插件给本地宿主增加一个小功能。每完成两轮运行时调用，输出一次计数。宿主可以随时查询，退出时还能读到最后一轮的结果。整个示例使用真实的 Kernel、Core 和事件机制，只有模型运行时是模拟的。无需账号、网络、数据库或 IM。

## 先跑一次

在源码仓库根目录操作。需要 Node.js 22.13+、npm 10+。新检出仓库先用 `npm ci` 安装工作区依赖。之后一条命令即可离线运行。

```sh
npm run build --silent && node examples/plugins/run.mjs
```

默认输出如下。

```text
Started: runtime-fake-echo -> core -> example-counter -> example-reporter
Milestone: 2
Completed turns: 3
Final total: 3
```

[配置文件](../examples/plugins/profile.json)故意把消费者写在前面。Kernel 根据依赖先启动运行时和 Core，再启动计数器和报告插件。第二轮触发事件。第三轮结束后，宿主直接查询计数服务。最后一行由报告插件在释放资源时输出，此时上游计数器仍可用。

可以只改示例配置，再运行 `node examples/plugins/run.mjs`。

- 把 `every` 从 2 改成 1，每轮都会输出一条 `Milestone`。设为 0 会在任何插件启动前报配置错误。
- 把 `runtime-fake-echo` 换成 `runtime-fake-stream`。后者分段发出文本，总数仍为 3。两个运行时都提供 `pasa.runtime`，不能在同一 Kernel 同时启用。
- 给 `example-reporter` 加 `"enabled": false`。宿主仍能查询总数，里程碑和退出时的报告消失。

## 读懂两个插件

打开 [counter.mjs](../examples/plugins/counter.mjs)。文件使用带类型注解的 JavaScript，可直接交给 Node 运行。[类型声明](../examples/plugins/counter.d.mts)供 TypeScript 宿主导入。写 TypeScript 插件时，可用以下写法在共享模块中定义同一组契约，消费者直接导入。

```ts
import { createServiceKey, defineEvent } from "@pasa/types";

export const counterKey = createServiceKey<{ read(): number }>("example.completed-turns");
export const milestone = defineEvent<{ completed: number }>("example.turn-milestone", 1);
```

**计数器**通过 `requires.services` 声明对 `pasa.session` 的依赖，确保 [Core 会话服务](../packages/core/src/session.ts)先就绪。在 `setup` 中用 `ctx.provide(counterKey, …)` 暴露只读查询，并用 `ctx.on(sessionEvent, …)` 接收运行时事件。仅 `completed` 终态增加计数。满足间隔时，`await ctx.emit(milestone, { completed })` 只发送累计数字。计数保存在本次启动的闭包里，既不记录消息正文，也不跨重启累加。

**报告插件**通过 `ctx.get(counterKey)` 取得服务，通过 `ctx.on(milestone, …)` 接收通知。它只依赖计数服务的兼容版本。替换实现时保留服务和事件契约即可。`createReporter(write)` 把输出方式交给宿主，测试可把结果收集到数组。

这里统计当前 Kernel 的已完成运行时轮次。一个用户请求可能涉及多轮推理，独立 Worker 子 Kernel 有自己的事件总线。该数字不能用作模型调用次数、成功任务数或账单。跨角色排查请用[运行轨迹](Execution-Trace.md)。

## 接入自己的宿主

可直接参考 [run.mjs](../examples/plugins/run.mjs)。内置与第三方插件遵循同一份 [插件契约](../packages/types/src/plugin.ts)。接入分为两步。

1. **静态注册。** 宿主导入可信插件对象，传给 `new Kernel(catalog, options)`。注册决定可用范围。`requiredPlugins` 可指定宿主必须启用且不可选的插件。
2. **配置启用。** 在 `schemaVersion: 1` 的 `plugins` 数组里选择插件。`id` 要与清单一致，默认启用且必需。`enabled: false` 跳过该项。`optional: true` 允许特定启动失败降级。调用 `await kernel.start(profile)`，检查 `activePlugins` 和 `skippedPlugins`。运行时用 `kernel.get(key)` 访问服务，在 `finally` 里 `await kernel.stop()`。

如果你维护自己的 Pasa 源码分支，想让本地 CLI 和 Web 一起使用这两个插件，可在 [chat.ts](../packages/cli/src/chat.ts) 加上以下静态导入。

```ts
import { counterPlugin, createReporter } from "../../../examples/plugins/counter.mjs";
```

在该文件构造 `catalog` 的数组内追加 `counterPlugin, createReporter(console.error)`，保留原有插件。输出到标准错误可避免混入 CLI 对话。复制 [local.json](../examples/local.json) 为 `examples/local-with-counter.json`，把下面两个对象追加到原有 `plugins` 数组中，不要嵌套数组。

```json
[
  { "id": "example-counter", "config": { "every": 2 } },
  { "id": "example-reporter" }
]
```

用 `npm start -- examples/local-with-counter.json` 或 `npm run web -- examples/local-with-counter.json` 启动自己的构建。计数在终端显示，重载后重新开始。正式接入时，将插件放进宿主实际构建和打包的模块。仓库里的示例目录不随当前本地 npm 包分发。

直接运行演示无需修改 CLI。示例配置只有 Core 和模拟运行时及两个自定义插件，不能直接作为完整 PA 的启动模板。交互式宿主还要求 `assistant` 和配套服务。单轮演示 [index.ts](../packages/cli/src/index.ts) 使用独立目录。当前没有按文件路径或包名动态加载插件的入口，单改 JSON 无法安装代码。进程内插件与宿主共享权限，仅运行可信代码。

## 契约与故障处理

- **版本与依赖。** `manifest.id` 在目录中唯一。`version` 和 `provides` 的值是具体 SemVer 版本。`apiVersion` 是兼容范围，当前插件 API 为 `1.0.0`。`requires.services` 按服务版本匹配。只有依赖特定实现时才用 `requires.plugins` 匹配插件版本。依赖插件本身不会赋予读取其服务的资格。每个服务只能有一个启用的提供方。
- **配置与注册。** `definePlugin` 通过 `schema.parse` 校验和转换配置。解析时避免外部副作用。没有 schema 的插件不能接收 `config`。缺少提供方、冲突、版本不兼容、依赖环和错误配置都会阻止启动，`optional` 也不能绕过。只在 `setup` 注册服务，清单声明的服务必须全部提供。插件可读取已声明依赖的服务及自己已注册的服务。
- **事件与释放。** 事件由名称和整数版本路由。类型约束在开发时生效，外部输入应先校验。`emit` 依订阅顺序等待各处理器，失败会汇总抛出，耗时和异常会影响发送方。`on` 返回可重复调用的取消订阅函数。每取得一项资源就注册 `onDispose`。卸载按启动逆序进行，每个插件先解除订阅，再倒序释放资源，最后注销服务。已在执行的处理器由插件自行收尾。旧的 JavaScript 引用不会自动失效，因此示例的 `read()` 也检查关闭状态。
- **失败回滚。** 可选插件 `setup` 失败且清理成功时进入 `skippedPlugins`，依赖它的可选插件也跳过。必需插件失败、必需依赖被跳过或可选插件回滚失败都会触发整体回滚。重启前先停止整个 Kernel，当前没有单个插件热插拔接口。

## 测试与下一步

```sh
node --test test/plugin-example.test.mjs test/kernel.test.mjs test/runtime.test.mjs
```

[示例测试](../test/plugin-example.test.mjs)运行文档入口，切换两种模拟运行时，验证取消、无重复订阅、非法配置、缺失依赖、逆序回滚与再次启动。进一步参阅 [Kernel 测试](../test/kernel.test.mjs)。开发运行时插件时可复用 [testRuntimeProvider](../packages/testkit/src/index.ts) 验证能力声明、终态、中断和恢复。

业务扩展应沿用对应服务。接入审批策略时可以提供 [JobExecutor](../packages/types/src/state.ts)，在 `execute` 中执行策略并在同一个 Kernel 替换原执行器。只有 PA 能发起新的 Worker 任务。事件监听器不能绕过 PA 直接写任务表。

## Mesh 准入、启动与外发检查

自定义宿主可在创建 [Mesh 插件](../packages/pack/src/index.ts)时传入 `policy`。例如，一个仅提供专家咨询的节点希望拒绝所有任务委托，并且只允许专业成员做只读核实。

```ts
import { packPlugin, type AccessPolicy } from "@pasa/pack";

const policy: AccessPolicy = {
  admit: request => request.source.kind === "consult",
  launch: plan => plan.permission === "readOnly",
  outbound: message => !message.text.includes("TEAM-ONLY"),
};

const mesh = packPlugin({ directory: "./mesh-state", policy });
```

三个回调均可选，同步返回布尔值。`admit(request: MeshRequest)` 检查接收方核实的请求来源和类型。首次接收、通过审批以及中断后重新提交时都会核验。`launch(plan: JobSubmission, request: MeshRequest)` 在每次实际启动前核对 PA 的任务计划和原始请求。让检查可重复，避免在其中计费或发通知。

`outbound(message)` 可进一步限制本机提交的任务或返回的回复。只读参数含 `kind`（`goal` 或 `reply`）、`capability`、`nodeId`、`grantId`、`requestId`、`traceId` 和 `text`。主机在提交、重新提交、回送和重放前核对。异常或非 `true` 均阻止外发。不要记录正文。内置的凭据和禁外发标记检查始终生效。

只有返回 `true` 才能继续原有流程。上述检查只能收紧[现有权限](Mesh.md#每次启动的权限)，不能代替主人审批、恢复已撤销的授权或开启成员写入。按宿主验证的 `source.nodeId` 和 `source.kind` 判断，勿从对方名称或正文推断身份。`request.policy.reply` 是接收方的[回复外发设置](Mesh.md#哪些内容能发给对方)。`allow` 只允许直接回送获准分享的答复，不能据此放宽准入或执行检查。CLI 暂不支持动态加载此类插件。

### 实现只读专业成员

[Worker 执行器](../packages/executor-workers/src/mesh.ts)每轮只解析最终助手回复里的一个 JSON 请求。用户正文、文件内容和流式片段都不会触发工具。例如成员可先返回 `{"meshTool":"search","query":"试用期"}`，下一轮返回 `{"meshTool":"read","path":"mesh/school.md","line":1}`。路径只在宿主枚举的虚拟目录中匹配，不能直接拼成系统路径。

运行时须支持不带原生工具、项目上下文的全新会话。无法满足条件时拒绝执行。宿主在运行时绑定 `checkMeshRead()` 核对有效授权，用 `onMeshRead(path,text,firstLine)` 记录实际读取的已发布完整行。仅可信执行器在读取获准内容后才能调用该回调。把搜索结果、模型输出或私有文件标成已发布会破坏外发边界。证据不跨请求复用。详见[外发审核](Mesh.md#哪些内容能发给对方)。

## 为新运行时声明工作区格式

在运行时插件中定义一次布局，作为 `withRuntimeModels(plugin, models, workspace)` 的第三个参数，并在 `ctx.provide(runtimeProviderKey, …)` 返回的服务上暴露同一个 `workspace`。前者可在不启动模型时查询，后者允许正在使用的插件覆盖自身默认值。

```ts
import type { RuntimeWorkspaceLayout } from "@pasa/types";

const workspace = {
  entry: "STUDIO.md",
  skillRoots: [".studio/skills", ".agents/skills"],
  discovery: "native",
  instructionField: "systemPrompt",
} as const satisfies RuntimeWorkspaceLayout;
```

- `entry` 是角色目录下的单个入口文件名。`skillRoots` 按优先级列出兼容的相对目录。项目默认使用第一个，角色目录可复用已生成的兼容副本。技能路径为 `<目录>/<技能名>/SKILL.md`，首行是 YAML 前置区的分隔符。
- `discovery` 描述托管会话能否自动发现技能。`instructionField` 用于说明插件如何传入指令。插件仍须把统一指令实际传给运行时。宿主直接注入角色指令，避免依赖模型临时查找文件。
- 没声明布局时使用 `AGENTS.md`，不猜测技能路径。新插件由宿主显式注册。仅在配置里填写名称不会加载代码。

参见[布局测试](../test/runtime-layout.test.mjs)、[角色文件测试](../test/role-files.test.mjs)和[启动与交班](Daily-Memory.md)。
