# 在同一套 PA 和 Worker 上切换运行时

[English](en/Runtimes.md) · **简体中文**

在项目根目录选择一个入口。用哪个运行时，就先在对应的本机应用中登录。输入的消息、显式保存的记忆和任务内容会交给选中的运行时。请在允许其读取的工作目录运行。

```sh
npm start -- examples/codex.json
npm start -- examples/claude.json
npm start -- examples/deepseek.json
```

每个 Kernel 只启用一个提供 `pasa.runtime` 的插件。主运行时默认沿用启动模板，可在 Web 的“设置 → 工作区与运行时”更换。可在“工作目录”旁点“选择”浏览 Pasa 主机上已有的目录，保存后重载。[Pasa Club](Workers.md) 可为成员指定不同运行时，宿主按需启动独立的子 Kernel。三个例子使用各自的 SQLite 文件。恢复任务时使用原配置、工作目录及原账号，并保留运行时的本地会话。

## 模型与推理强度

在 Club 点 PA、影子或 Worker 头像，打开设置，选运行时、模型与推理强度。保存并选择“重载并生效”。同一运行时可以给三个角色选择不同模型。空选项表示不额外指定，由启动模板或运行时决定。续接原会话时，运行时可能保留上次使用的值。需要确定强度时可显式选定。

- 影子和 Worker 选择“跟随 PA”时继承 PA 的模型与推理强度，可以只改强度。单独指定模型后，默认使用该模型自己的强度设置。
- 换运行时时清除原插件的选项。临时改派到其他运行时只影响这次任务，原成员设置保留。
- 选项来自本机插件。打开设置只查询元数据，不提交模型请求。目录不代表账号配额或可用性。无法动态发现时，插件可提供标明来源的预置列表。

| 插件 | 选项来源 | 参数交给运行时的位置 |
| --- | --- | --- |
| Codex | app-server 分页 `model/list`，每个模型各有推理强度 | `turn/start` 的 `model` 和 `effort`，首轮和续接均传递 |
| Claude Code | CLI 的 SDK 初始化响应，支持自定义模型 ID | `--model` 与 `--effort` |
| DeepSeek Harness | 本机 SDK 的配置描述，支持自定义模型 ID | `initialize` 的 `model` 和 `reasoningEffort`，变更时重建进程并续接会话 |

第三方插件用 [withRuntimeModels](../packages/types/src/runtime.ts) 在启动前暴露 `models.list(config)` 与 `models.validate(selection)`。前者返回目录，后者同步检查插件支持的参数。宿主从注册表选插件，Web 只读取 `GET /api/models?runtime=运行时标识` 返回的目录。Core 只向 `open` 和 `resume` 传可选的 `model`、`effort` 字符串，厂商协议由插件处理。每次请求的选择可在[调试轨迹](Debug.md)查看。

## 常用配置

选择“沿用启动模板”可保留模板中的命令、账号线路和参数。显式选择 Codex、Claude Code 或 DeepSeek Harness 时，使用内置适配器的默认启动方式，DeepSeek 使用桌面账号，模板中的命令和凭据不会随之复制。工作目录留空时沿用模板目录或运行时默认值。后续输入和显式记忆可能发送给所选服务，模型侧的会话历史不会跨运行时迁移。

如需自定义启动参数，在启动模板中编辑对应的运行时插件记录。例如，下面的配置指定 Claude Code 主会话的工作目录。成员 `writer` 即使跟随 PA 使用 Claude Code，默认也会在 `./demo-workspace/workers/writer` 工作。详见 [Worker 工作目录](Workers.md#工作目录)。

```json
{ "id": "runtime-claude", "config": { "cwd": "./demo-workspace" } }
```

`cwd` 默认取启动 Pasa 的当前目录。三个插件都接受可执行文件的名称或路径 `command`，不接受附带参数的 shell 指令。三个运行时插件的 `config` 都可选填 `model` 和 `effort`。密钥由运行时管理，项目配置中无需填入。

| 插件 | 实际调用 | PA 与 Worker |
| --- | --- | --- |
| `runtime-codex` | Codex app-server | 使用独立线程。默认只读，普通 Codex Worker 可单独[开启工作区写入](Workers.md#codex-工作区写入) |
| `runtime-claude` | Claude Code 的 `--print --output-format stream-json` | PA 可禁用工具，Worker 仅请求 Read、Glob、Grep |
| `runtime-deepseek` | DeepSeek Harness 的 `dsh --profile sdk` | PA 可禁用工具，Worker 请求 read、read_image、glob、grep，使用只读权限预设 |

### Codex

PA、影子在同一个 app-server 中分别持有自己的会话，换会话或停止服务时释放。续接时，若同一个线程明确报告已有写入进程，插件只在提交本轮前尝试一次 `thread/fork`。成功后从历史分支继续并保存新线程 ID，原会话保留。两个分支后续独立。Worker、已提交的请求、其他错误不会自动分叉重试。

### Claude Code

默认从 PATH 运行 `claude`。适配器通过标准输入发消息，使用 `--session-id` 和 `--resume` 续聊。每轮重新应用宿主指令，启用 safe mode，限制 MCP 和斜杠命令。只接受当前会话成功且完整的 `result` 作为最终回复。若安装版本不支持相应选项，先检查 `claude --help`。具体参数见 [Claude Code CLI 参考](https://code.claude.com/docs/en/cli-reference)。

### DeepSeek Harness

macOS 优先使用 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`，其他情况从 PATH 查找 `dsh`。也可通过 `command` 覆盖。使用 [Harness SDK 的 JSON-RPC 协议](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md)，无需安装 Python SDK。选择 [标准 SDK 配置](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/sdk-app/README.md)以复用本机登录和只读预设。

- 已登录桌面应用时，默认使用 `deepseek-account`。
- 环境中存在 `DEEPSEEK_API_KEY` 时，默认改用 `deepseek-official`。要使用保存在 Harness 内的 API 密钥，也可显式设置 `"provider": "deepseek-official"`。参见 [Harness 模型配置](https://deepseek-harness.github.io/deepseek-harness/en/guide/providers)。
- 默认模型为 `deepseek-flash`。如果使用自定义 `DSH_HOME`，恢复时保持同一路径。
- 每次调用生成临时插件配置，限定本轮工具、关闭会话日志上传组件并注入系统指令。结束后清理临时文件。适配器只从本轮 `assistant/message` 的模型文本块取答案，并检查 `turn/end` 与 `session/wait`。工具结果和推理块不会进入 PA 控制协议。

两个子进程插件均通过 `--version` 探测命令。登录、模型额度和网络是否可用在首轮实际请求时确认。Claude Code 按轮启动子进程。Harness 为 PA 和影子各自保留常驻进程，Worker 按任务启动。运行时可能自行留存原始会话以支持续聊。Pasa 轨迹只接收工具调用阶段和供应方实际报告的统计字段，不保存这些命令的原始输出。Claude Code 按轮报告用量，Harness 按模型消息报告。缓存计数单列，费用缺失时不估算。强制终止期间若运行时未落盘，会话可能无法恢复。

## 本机验证

在独立临时目录，使用 Claude Code 2.1.355 和 DeepSeek Harness Desktop 0.3.0-rc.5 验证了以下场景。使用同一版本的默认内置工具集，其他版本和自定义配置可能有差异。

1. PA 只答指定单词。关闭子进程，以原 session ID 恢复后能复述该单词。
2. 通过 CLI 自然语言要求后台只读一份合成文件，紧接着发送另一条聊天消息。两个运行时均返回任务编号、回答第二条消息、交付正确的文件内容，未显示控制块。
3. 在两个任务的轨迹中均观察到 Worker 工具开始和完成，以及模型用量。检查轨迹表未发现文件中的测试标识。Claude Code 还返回了费用，Harness 未返回费用。
4. 用本地模拟模型检查真实 Harness 的请求，确认无工具模式下工具列表为空，Worker 只暴露表中列出的四个只读工具。真实云端验证走桌面账号，未测试真实 API 密钥计费。

离线测试无需登录或调用模型，覆盖共同契约、重复打开会话、取消和关闭、失败和截断、不可信或过期输出过滤。

```sh
npm run build
node --test test/m2-runtimes.test.mjs
```
