# 在 Codex 中记录变更

**简体中文** · [English](en/codex.md)

Codex 原生插件在任务运行时采集轮次和工具调用。要审查或恢复改动，请在同一台机器、同一用户和工作树中打开 [Diff Replay Web 或 CLI](cli.md)、[Paseo](paseo.md) 或 [Orca](orca.md)。安装原生插件不会自动安装审查界面。

## 安装：任选一种

需要支持 `codex plugin` 的 Codex CLI、Node.js 20+、Python 3.10+ 和 Git。请使用实际运行任务的账号和配置目录；如果设置了 `CODEX_HOME`，管理和运行时应使用同一值。

**使用 Diff Replay**：打开 Web 右上角的「设置」，选择 Codex，点击「安装插件」，或在终端执行：

```sh
diffreplay install codex
```

**使用 Codex 从 GitHub 安装**：

```sh
codex plugin marketplace add CoZooo/DiffReplay
codex plugin add diffreplay@cozooo
```

**从 ZIP 安装**：解压 `diffreplay-codex.zip`，保留完整的 `codex` 目录，包括隐藏文件夹。把示例路径替换为解压后的目录，不要指向其中的 `plugins/codex` 子目录：

```sh
codex plugin marketplace add "/绝对路径/codex"
codex plugin add diffreplay@cozooo
```

如果已添加同名市场，先运行 `codex plugin marketplace list` 核对来源。不要为同一套配置重复添加本地目录和 GitHub 市场。

## 信任并确认记录

1. 在 Codex 会话中打开 `/hooks`，核对并信任 Diff Replay 的钩子。安装或启用插件不代表已信任；更改命令后可能需要重新确认。
2. 重新打开 Codex，在项目目录完成一次文件编辑。运行 `codex plugin list` 核对插件列表；安装了 Diff Replay CLI 时，也可以执行 `diffreplay status codex`。
3. 在相同工作树运行 `diffreplay history --backend codex`，或在 Web 总览选择「查看历史」。选择某一轮即可查看文件差异和可用的步骤。

## 已有钩子时

- 如果已在 Paseo 或 Orca 中启用 Codex 钩子，直接运行 `diffreplay install codex` 即可。安装和卸载 Codex 插件都不会移除这些钩子。
- 如果以前用 Diff Replay CLI 安装过钩子，执行 `diffreplay migrate codex` 或在 Web 选择「切换为原生插件」。在 `/hooks` 中信任插件后，再执行一次迁移。
- 若提示手动配置冲突、同名插件来源不明或无法核实状态，先检查当前配置和插件列表。Diff Replay 不会覆盖手动钩子或替你信任命令。
- 由 Paseo 或 Orca 启动的任务优先沿用平台的记录设置。若已经能逐轮审查，无需再启用增强钩子。已用宿主安装的 Codex 钩子只在对应宿主完成委托后生效。

## 停用与移除

在 Codex 的插件设置里启用或停用原生插件。对于从 Diff Replay 安装或通过上述 GitHub 市场安装且已核实来源的插件，可在 Web 右上角的「设置」点击「卸载插件」或执行 `diffreplay uninstall codex`。其他来源请通过 Codex 管理，例如 `codex plugin remove diffreplay@cozooo`。变更后重开 Codex；已保存的历史保留。

[历史与隐私](storage.md) · [审查与恢复](review.md) · [常见问题](faq.md)
