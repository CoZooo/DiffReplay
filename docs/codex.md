# 在 Codex 中记录变更

**简体中文** · [English](en/codex.md)

Codex 原生插件记录轮次和工具调用，自带 MCP 服务和 Skill。安装后可直接让 Codex 查找改动，无需另装 CLI 或手动注册 MCP。需要图形界面时，可用 [Diff Replay Web](cli.md)、[Paseo](paseo.md) 或 [Orca](orca.md) 打开同一工作树。

## 安装：任选一种

需要支持 `codex plugin` 的 Codex CLI、Node.js 20+、Python 3.10+ 和 Git。请使用实际运行任务的账号和配置目录；如果设置了 `CODEX_HOME`，安装和使用时请指定相同的绝对路径。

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
3. 在新会话中输入「用 Diff Replay 预览上一轮改了什么」。也可以在 Skill 列表中选择 `diffreplay:diffreplay`。如果搜不到历史，请检查启动 Codex 的项目目录和 `DIFFREPLAY_HOME` 是否与采集时一致。

## 让 Codex 预览撤销

默认只能查看历史。要预览撤销、恢复或重做，请在项目目录中为这次启动开启写入权限：

```sh
DIFFREPLAY_MCP_WRITE=1 codex
```

例如：「预览撤销上一轮对实现和测试的改动，保留我后来写的日志。」核对待写入的差异后，再决定是否应用。下一次正常启动 Codex 时，插件恢复只读。详见 [MCP 与 Skill](mcp.md)。

## 已有钩子时

- 如果已在 Paseo 或 Orca 中启用 Codex 钩子，运行 `diffreplay install codex` 后，终端和宿主共用插件钩子。如果 `/hooks` 仍列出两套 Diff Replay 钩子，可运行 `diffreplay update codex`，或在 Web 的「软件更新」中检查后点「合并重复钩子」。
- 如果以前用 Diff Replay CLI 安装过钩子，执行 `diffreplay migrate codex` 或在 Web 选择「切换为原生插件」。在 `/hooks` 中信任插件后，再执行一次迁移。
- 若提示手动配置冲突、同名插件来源不明或无法核实状态，先检查当前配置和插件列表。Diff Replay 不会覆盖手动钩子或替你信任命令。
- 由 Paseo 或 Orca 启动的任务沿用各自的记录设置。未在 `/hooks` 信任插件时，宿主仍可自行记录。用 `diffreplay uninstall codex` 卸载插件后，只恢复仍在使用的宿主钩子。

## 更新

运行 `diffreplay update codex --check` 查看版本、重复注册和钩子信任状态，不会更改配置。运行 `diffreplay update codex` 更新已启用的本地插件。即使没有新版，也会合并可核实的重复钩子。已停用的插件会保持停用。更新后重启 Codex；如果 `/hooks` 提示命令有变化，请重新核对。

通过 GitHub 市场安装的插件请用 Codex 更新。在终端刷新市场并安装新版：

```sh
codex plugin marketplace upgrade cozooo
codex plugin add diffreplay@cozooo
```

从 ZIP 安装时，先用新版替换已登记目录里的插件文件，再执行第二条命令。`codex plugin add` 会启用插件。

## 停用与移除

在 Codex 的插件设置里启用或停用原生插件。对于从 Diff Replay 安装或通过上述 GitHub 市场安装且已核实来源的插件，可在 Web 右上角的「设置」点击「卸载插件」或执行 `diffreplay uninstall codex`。其他来源请通过 Codex 管理，例如 `codex plugin remove diffreplay@cozooo`。变更后重开 Codex；已保存的历史保留。

[历史与隐私](storage.md) · [审查与恢复](review.md) · [常见问题](faq.md)
