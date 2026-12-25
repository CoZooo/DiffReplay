# 在 Antigravity 中记录变更

**简体中文** · [English](en/antigravity.md)

通过 Diff Replay CLI、Web 或 `agy` 安装的原生插件都显示在 `agy plugin list` 中。用 [Web 或 CLI](cli.md)、[Paseo](paseo.md) 或 [Orca](orca.md) 查看历史和回溯文件。原生插件负责采集，不会自动安装审查界面。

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

重启 agy，执行一次修改文件的任务。在相同工作树运行 `diffreplay` 打开「查看历史」，或运行 `diffreplay history --backend antigravity`。若后台任务尚未结束，最近几条消息可能合并为一轮。

打开 Web 右上角的「设置」，选择 Antigravity，可核对插件状态和版本。对于已识别的原生插件，可在这里启用、停用或卸载，也可使用以下命令：

| 操作 | Diff Replay CLI | Antigravity CLI |
| --- | --- | --- |
| 查看 | `diffreplay status antigravity` | `agy plugin list` |
| 启用 | `diffreplay enable antigravity` | `agy plugin enable diffreplay` |
| 停用 | `diffreplay disable antigravity` | `agy plugin disable diffreplay` |
| 卸载 | `diffreplay uninstall antigravity` | `agy plugin uninstall diffreplay` |

变更后重启 agy。在 Web 点「重新检查」获取最新状态。卸载不会清除已保存的历史。

## 从托管钩子切换

如果曾通过 Diff Replay CLI 配置独立钩子，可执行 `diffreplay migrate antigravity`，或在 Web 中点击「切换为原生插件」。确认原生插件已启用后才移除由 CLI 管理的独立钩子。若 Orca 也在使用同一组钩子，先在 Orca「后端」中停用这项增强记录，再切换。手工配置和无法确认来源的条目不会被覆盖。

## 与平台插件一起使用

- **Paseo**：默认自动记录，无需单独为同一会话安装插件。在对话卡片中点「审查差异」。
- **Orca 终端**：默认可记录。若已启用原生插件，在「后端」核对状态即可。
- **Orca 原生聊天**：使用默认配置时，如果没有原生插件，可在「后端」选择 Antigravity 并点击「启用增强记录」。这会修改 `~/.gemini/config/hooks.json`，也会记录使用同一配置的外部 agy 会话。使用独立配置目录的账号不会自动继承这些设置。无法识别轮次时，可改用 Orca 终端，或在任务前后各保存一个检查点。

[历史与隐私](storage.md) · [审查与恢复](review.md) · [常见问题](faq.md)
