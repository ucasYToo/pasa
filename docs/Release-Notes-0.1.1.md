# Pasa v0.1.1 发布说明

**简体中文** · [English](en/Release-Notes-0.1.1.md) · [npm](https://www.npmjs.com/package/pasa-cli/v/0.1.1) · [GitHub Release](https://github.com/ucasYToo/pasa/releases/tag/v0.1.1)

## Web 后台支持密码登录

`pasa --web` 仍然只在本机监听。添加 `--password` 即可启用控制台密码。在可信内网或 VPN 中，可以在云电脑上运行以下命令。

```sh
pasa --web --host 0.0.0.0 --password
```

在终端隐藏输入至少 12 个字符的密码，然后用浏览器访问云电脑内网 IP 的 4173 端口。持有密码的人拥有完整的后台管理权限。顶栏的「退出登录」会断开该浏览器的登录会话，Pasa 继续运行。

HTTP 会明文传输密码和会话 Cookie。公网访问请配置 [HTTPS 反向代理](Reference.md#远程管理后台)，保持服务端口私有。[登录自启动](Autostart.md)请使用 `--password-file`，登录项只需记录文件路径。

## 找任务、看进展

- **概览**显示中断任务入口，方便查看记录再决定是否恢复。近期消息和对应轨迹可以分别打开。
- **任务中心**委托后回到 PA 对话，能看到追问和派活结果。提交失败会保留草稿。
- **Pasa Club** 在成员列表标出运行时，支持筛选进行中的会话、未读结果和精确查找任务编号，例如 `#12` 或 `j12`。
- **快速查找**支持用 ⌘K 或 Ctrl+K 搜索设置、Worker 和任务。切换语言时会提醒未保存的修改。

## 升级

先等当前任务完成，再停止原实例。使用 macOS 或 Linux、Node.js 22.13+ 和 npm 10+，运行以下命令。

```sh
npm install --global pasa-cli@0.1.1
pasa --version
```

回到原工作目录，使用原配置及访问参数启动。想先试用，可通过 `pasa --demo` 运行独立的模拟任务。另见[离线安装](Reference.md#离线安装)和[备份与回退](Release.md#升级备份与回退)。

[上一版 · v0.1.0](Release-Notes-0.1.0.md)
