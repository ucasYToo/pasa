# Pasa 的 npm 更新

[English](en/Updates.md) · **简体中文**

npm 发行包和本地打包的名称都是 `pasa-cli`，安装后的命令是 `pasa`。Pasa 默认不访问公共更新源。源码下的 `npm run web`、`npm start` 和链接到工作区的命令可以查看当前版本，不会自动联网更新或改写源码。

## 本地安装

使用 macOS 或 Linux、Node.js 22.13+ 和 npm 10+。以下示例用一个独立、可写的 npm 全局前缀，保留系统已有的命令。此前使用过 `@pasa/cli` 私有测试包的用户，请另选空前缀安装 `pasa-cli`。旧包不会自动迁移。工作区内部包仍名为 `@pasa/cli`。

从自己选择的 npm 源安装发行版。

```sh
prefix="$HOME/.local/pasa"
npm install --global --ignore-scripts --prefix "$prefix" pasa-cli
"$prefix/bin/pasa" --version
```

也可以在仓库根目录构建本地包并离线安装。两种方式任选一种。

```sh
npm ci
npm run pack:local
prefix="$HOME/.local/pasa"
npm install --offline --ignore-scripts --global --prefix "$prefix" .pasa/releases/pasa-cli-0.1.1.tgz
"$prefix/bin/pasa" --version
```

打包命令打印实际文件名。版本取自根目录的 `package.json`，可以在其中填写可选的 `pasaReleaseNotes`。包里包含编译好的 CLI、运行时依赖、控制台和示例模板。工作目录、数据库、记忆和私人文档不随包分发。

在独立工作目录里启动服务，已有实例沿用原来的工作目录和配置。避免从安装目录运行或在其中存放数据。以下示例使用离线回显，适合先检查界面。不要同时启动使用同一份数据库的多个进程。

```sh
mkdir -p "$HOME/pasa-home"
cd "$HOME/pasa-home"
"$prefix/bin/pasa" --web "$prefix/lib/node_modules/pasa-cli/examples/local.json"
```

## 选择更新方式

要开启检查，在服务的启动环境设置 `PASA_UPDATE_REGISTRY`，值为自己信任的 npm 兼容源基址。环境变量只在启动时读取。没有可信源时留空即可。所有使用同一个全局安装目录的实例都会在下次启动时用到新版。

在“设置 → 服务与账号”选择方式。也可以使用主实例的 Web 对话、CLI 或已接入的共享 IM。使用支持自管理的模型时，可以说“以后帮我自动安装 Pasa 稳定版”或“以后升级前先问我”。更新方式按实例和更新源保存，换源后默认重新使用“检查并提醒”。

| 指令 | 行为 |
| --- | --- |
| `/update` | 查看当前进程版本、更新方式、检查或安装结果 |
| `/update check` | 立即检查。处于自动安装模式时会继续安装新版 |
| `/update install 0.1.1` | 将示例版本替换为刚检查到的实际版本，仅安装这一次 |
| `/update mode notify` | 默认方式。每日检查，发现新版交给影子评估。值得升级时由 PA 询问 |
| `/update mode auto` | 持续授权自动安装兼容稳定版。包含符合条件的大版本 |
| `/update mode off` | 关闭后台检查，仍可手动检查和安装 |

服务运行期间启动时先核对上次检查时间，常规间隔约 24 小时，发生错误后约 1 小时再试。自动检查按版本去重提醒。升级后的首次自动巡查也会让影子评估新能力是否值得推荐。对话管理通过 PA 的 `manage` 动作提交，回执跟随原会话。Web 通过 `GET /api/state` 的 `updates` 字段和同源 `POST /api/updates` 使用同一个服务。

## 更新源和生效时机

- 使用 HTTPS，回环测试允许 HTTP。源需提供 `GET <基址>/pasa-cli/latest`。响应包含 `name` 为 `pasa-cli`、`pasaDistribution` 为 1、稳定版 `version`、`engines.node`、同源的绝对地址 `dist.tarball` 和 `dist.integrity`（`sha512-` 加 Base64 摘要）。`pasaReleaseNotes` 可选。当前不跟随重定向，也不读取 npm 登录凭据。
- 安装前重新核对版本与摘要，再校验下载的文件。校验可以发现文件变化，发布者身份仍取决于所选源。只使用有权向这台机器分发代码的源。
- 宿主在临时目录离线安装，禁用 npm 生命周期脚本，检查发行标记并运行新版 `pasa --version`。通过后保留旧版并切换安装目录。下载、检查或试运行失败时保留原版，目录切换报错时尝试恢复。
- 已运行的服务和页面资源继续使用旧版。等当前工作结束，再停止并用原命令启动服务。刷新网页或重载设置不会切换服务进程。启动后用 `/update` 查看实际运行版本。安装检查不包含真实模型或 IM 的连通性验证。

## 手动恢复

若新版启动有问题，先停用共用此安装目录的服务。以下示例恢复先前的 0.1.0 并另存当前版本。确认备份版本和目录无误再执行，重新启动时先移除更新源，避免再次自动安装。备份只覆盖程序文件，重要实例需另行备份数据。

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

## 离线回归

在仓库根目录运行 `npm run build` 和 `node --test test/npm-*.test.mjs test/web-updates.test.mjs`。测试创建临时 npm 前缀和回环更新源，实际安装两版，验证损坏包、版本替换、自动安装、对话管理、页面与进程版本、旧版备份和重启恢复。测试使用模拟模型，不发布包。
