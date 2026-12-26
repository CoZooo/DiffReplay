# 在 Antigravity 中记录变更

**简体中文** · [English](en/antigravity.md)

Antigravity 原生插件记录文件改动，自带 MCP 服务和 Skill。安装后可直接让 Agent 查询历史，无需另装 CLI 或手动注册 MCP。需要图形界面时，可用 [Diff Replay Web](cli.md)、[Paseo](paseo.md) 或 [Orca](orca.md) 打开同一工作树。

## 安装：任选一种

在运行任务的机器上准备好支持 `agy plugin` 的 Antigravity CLI、Node.js 20+、Python 3.10+ 和 Git。使用自定义配置目录时，请在同一账号和配置下安装、管理并运行 Agent。

| 入口 | 操作 |
| --- | --- |
| Diff Replay Web | 「设置」→ Antigravity →「安装插件」 |
| Diff Replay CLI | `diffreplay install antigravity` |
| agy 直接安装 | `agy plugin install https://github.com/CoZooo/DiffReplay` |
| ZIP | 解压 `diffreplay-antigravity.zip`，执行 `agy plugin install "/绝对路径/antigravity"` |

如果列表已有 Diff Replay，先查看插件是否启用，不必换另一种方式重复安装。

## 查看与管理

在项目目录重启 agy，完成一次文件编辑后，试着问：「用 Diff Replay 预览上一轮改了哪些文件。」也可输入 `/diffreplay` 选择 Skill。若搜不到历史，在 `/mcp` 中查看 `diffreplay_history` 的连接状态，并检查启动目录是否与采集时一致。后台任务尚未结束时，最近几条消息可能合并为一轮。

默认只能查看历史。要预览撤销、恢复或重做，在项目目录运行 `DIFFREPLAY_MCP_WRITE=1 agy`。例如：「预览撤销上一轮对实现和测试的改动，保留我后来写的日志。」核对差异后再决定是否应用。详见 [MCP 与 Skill](mcp.md)。

打开 Web 右上角的「设置」，选择 Antigravity，可核对插件状态和版本。对于已识别的原生插件，可在这里启用、停用或卸载，也可使用以下命令：

| 操作 | Diff Replay CLI | Antigravity CLI |
| --- | --- | --- |
| 查看 | `diffreplay status antigravity` | `agy plugin list` |
| 启用 | `diffreplay enable antigravity` | `agy plugin enable diffreplay` |
| 停用 | `diffreplay disable antigravity` | `agy plugin disable diffreplay` |
| 卸载 | `diffreplay uninstall antigravity` | `agy plugin uninstall diffreplay` |

变更后重启 agy。在 Web 点「重新检查」获取最新状态。卸载不会清除已保存的历史。

## 更新插件

用 Diff Replay CLI 或 Web 安装的插件可以随 `diffreplay update` 更新。想先查看版本，运行 `diffreplay update antigravity --check`。更新后，原来停用的插件仍会停用，历史记录和设置会保留。

如果使用的是 1.0.1 至 1.0.3 版 CLI，先运行 `diffreplay update` 更新 CLI。由这些版本安装的插件需要单独更新一次：运行 `diffreplay update antigravity`，或重启 Web 后单独更新 Antigravity。重启 agy 后，用 `agy plugin list` 核对版本。

若通过 GitHub 或 ZIP 安装，请按原方式重新安装新版，无需先卸载。若改过插件文件，请先备份改动；Diff Replay 不会自动覆盖这些文件。

## 从托管钩子切换

如果曾通过 Diff Replay CLI 配置独立钩子，可执行 `diffreplay migrate antigravity`，或在 Web 中点击「切换为原生插件」。确认原生插件已启用后才移除由 CLI 管理的独立钩子。若 Orca 也在使用同一组钩子，先在 Orca「设置 → 后端」中停用这项增强记录，再切换。手工配置和无法确认来源的条目不会被覆盖。

## 与平台插件一起使用

- **Paseo**：默认自动记录，无需单独为同一会话安装插件。在对话卡片中点「审查差异」。
- **Orca 终端**：默认可记录。若已启用原生插件，在「设置 → 后端」核对状态即可。
- **Orca 原生聊天**：使用默认配置时，如果没有原生插件，可在「设置 → 后端」选择 Antigravity 并点击「启用增强记录」。这会修改 `~/.gemini/config/hooks.json`，也会记录使用同一配置的外部 agy 会话。使用独立配置目录的账号不会自动继承这些设置。无法识别轮次时，可改用 Orca 终端，或在任务前后各保存一个检查点。

[历史与隐私](storage.md) · [审查与恢复](review.md) · [常见问题](faq.md)
