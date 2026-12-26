# 启用本地会话观察

[English](en/Hooks.md) · **简体中文**

在 macOS 或 Linux 上，用同一系统账号运行 Pasa 和要观察的工具。启动使用持久化数据库的 Pasa，例如 `pasa --web`。`--demo` 使用临时数据库，不会改写运行时设置。各运行时默认关闭观察。

## 注册并验证

1. 打开 **设置 → 本地观察**。如果要配置 DeepSeek Harness（DSH），先完全退出 DSH。
2. 打开对应运行时的开关。Pasa 直接注册用户级 Hook，**覆盖使用这份配置的所有工作目录**。切换仓库无需重新设置。DSH 重新打开后生效。
3. 使用 Codex 时，打开 Codex 自带的 `/hooks`，核对 Pasa 的命令、路径和实例标识，信任你认可的条目。**仅注册不会授信**。Codex 会跳过未信任的命令。命令变化后可能要重新审核。Pasa 不修改 `config.toml` 中的信任记录。
4. 保持 Pasa 运行。在两个不同的仓库分别新开会话，各发一条测试消息。在 **Pasa Club → 本地会话 → 对应运行时** 中按目录找到这两个会话，在「对话」里核对输入和最终回复，在「轨迹」里查看实际收到的步骤。详见[采集内容、保留期和状态共享](Local-Task-Collection.md)。

**从旧版升级**时，已经启用的单目录注册保留原范围。要覆盖其他仓库，在对应运行时旁点 **观察所有目录**。

## 会改哪些文件

在对应运行时下展开 **Hook 配置文件** 即可查看本机实际路径。

| 运行时 | 默认位置 | 自定义目录 |
| --- | --- | --- |
| [Claude Code](../packages/observer-hooks/src/claude.ts) | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |
| [Codex](../packages/observer-hooks/src/codex.ts) | `~/.codex/hooks.json` | `$CODEX_HOME/hooks.json` |
| [DeepSeek Harness](../packages/observer-hooks/src/dsh.ts) | `~/.dsh/profiles/{desktop,web,headless}/cordis.patch.yml` | `$DSH_HOME/profiles/{desktop,web,headless}/cordis.patch.yml` |

Claude Code 和 Codex 使用命令 Hook。DSH 在三个配置目录分别追加 Cordis 注册项，并在每个文件旁安装本实例的 `pasa-observer-*.mjs`。Pasa 只接收运行时发来的新事件，不扫描仓库或历史会话文件。

**关闭观察**时，先退出 DSH（如适用），在同一设置页关闭对应开关。Pasa 移除本实例的注册、停止监听并在 Club 隐藏该来源的会话。其他实例和原有命令保留。重新开启会覆盖所有工作目录。卸载 Pasa 前请先关闭各开关。单纯停止 Pasa 会保留注册，供下次启动继续使用。

如果一直显示「已注册 · 等待事件」，确认 Pasa 与运行时使用相同的配置目录，并重新启动工具。Codex 还要核对 `/hooks`。若注册失败，检查文件格式和写权限。适配器遇到不支持的配置结构会停止修改。

## 已验证范围

以下实测使用真实 CLI、隔离的 HOME 和本机模拟模型。不同版本和启动入口可能提供不同的事件。

| 工具 | 实测结果 | 范围 |
| --- | --- | --- |
| Claude Code 2.1.355 | `-p` 收到会话起止、用户输入和最终回复 | 此轮未启用工具 |
| Codex 0.180.0-alpha.5.1 | 在原生界面授信后，`codex exec --ephemeral` 收到会话起止、用户输入、模型与工具调用前后事件和最终回复 | 未授信时该轮没有 Hook 事件。中断回调未实测 |
| DSH 0.3.0-rc.5 | `headless` 收到会话起止、用户输入、模型与工具步骤、用量和最终回复 | desktop、web 只验证注册，尚未验证事件投递 |

在仓库根目录执行以下命令，默认使用测试数据。

```sh
npm run build
node --test test/m2-hooks.test.mjs test/codex-observation.test.mjs test/dsh-observation.test.mjs
```

已安装对应 CLI 时，可分别运行以下可选测试。Claude Code 和 DSH 使用本机模拟模型。Codex 自动测试只验证注册、待审核状态和移除，实际投递需要另行通过原生审核。

```sh
PASA_TEST_CLAUDE_HOOKS=1 node --test test/claude-native.test.mjs
PASA_TEST_CODEX_HOOKS=1 node --test test/codex-observation.test.mjs
PASA_TEST_DSH_HOOKS=1 node --test test/dsh-observation.test.mjs
```

## 兼容旧版 Claude Code 启动器

若启动模板已显式启用 `observer-hooks`、`observer-native`、`session-observer` 或 `shadow-triggers`，宿主保留模板的插件组合。旧版 `observer-hooks` 搭配[临时启动器](../packages/observer-hooks/src/launch.ts)仅观察指定根目录的会话状态，不提供新版的对话记录。迁移时撤销旧别名，在本地模板副本里移除旧观察组合，重启 Pasa 后按上面的步骤注册。
