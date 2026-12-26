# Diff Replay

**简体中文** · [English](README.en.md)

用本地 Web UI、命令行、Paseo 或 Orca，按对话轮次和执行步骤查看、比较、撤销 Agent 的文件改动。

例如，Agent 先重构函数，下一轮又给它加了日志。打开第一轮，你看到的仍是当时的重构。只想撤销其中一段？选中变更块，先预览它对当前代码的影响，再决定是否应用。

## 从终端开始

在 macOS 或 Linux 上准备好 Git、Python 3.10+、Node.js 20+ 和 npm。在项目目录运行：

```sh
npm i -g diffreplay-cli
diffreplay
```

只想试用？运行 `npx diffreplay-cli` 即可打开 Web UI，无需全局安装。

暂不支持原生 Windows。使用 WSL 时，请在同一个 Linux 环境中运行 Agent 和 Diff Replay。

浏览器会打开本机的项目总览。点击「查看历史」查找 Agent 的任务，或打开「最近一轮」查看它刚改过的文件。也可以运行 `diffreplay history` 找到轮次 ID，再用 `diffreplay turn 轮次ID` 查看差异。无需安装 Paseo 或 Orca。

![Diff Replay Web 项目总览](assets/web-zh-CN.png)

打开 Web 右上角的「设置」，选择 [Codex](docs/codex.md) 或 [Antigravity](docs/antigravity.md)，点击「安装插件」。也可以运行 `diffreplay install codex` 或 `diffreplay install antigravity`。Codex 还需在 `/hooks` 核对信任。已有托管钩子时，请按提示切换，避免重复配置。详见 [CLI 与 Web 指南](docs/cli.md)。

## 更新

运行 `diffreplay update --check` 查看当前版本和最新版本，或在 Web 的 **设置 → 软件更新** 中点「检查更新」。确认后用 `diffreplay update` 更新 CLI 和它管理的插件。Paseo 和 Orca 插件分别在各自的插件市场更新。

从 **1.0.3** 升级时，先运行 `npm i -g diffreplay-cli@latest`，再检查和更新插件。详见[更新与卸载](docs/cli.md#更新与卸载)。

## 选择模式

- **Turn · 轮次**（默认）：对比一轮任务开始和结束时的文件，或查看会话与 Agent 的累计修改。
- **[Step · 步骤](docs/steps.md)**：沿时间轴查看一轮中的输入、工具调用和公开回复。选择一步，核对命令、参数、执行结果、耗时和产物。有前后快照时，可查看这一步改过的文件。

在「设置」中开启 **仅记录 Turn**，即可停止保存新步骤及中间快照。已有步骤仍可查看，切换查看模式不会更改采集设置。

在[文件历史](docs/review.md)中选择「本轮开始前」或「本轮结束后」，可以查看当时的文件内容。要回到该版本，再点「预览恢复此文件」，无需逐轮撤销。

在「搜索」里按时间、命令、结果或文件名查找记录。插件自带 [MCP 和 Skill](docs/mcp.md)，新开会话后可以直接问：「上一次改重试间隔是哪一步？给我看当时的差异。」默认只读。

使用面板顶部的语言按钮可以在简体中文和 English 之间切换。

| Paseo · 查看工具调用和文件改动 | Orca · 并排比较历史版本 |
| --- | --- |
| ![Paseo 的执行步骤时间轴与工具参数](plugins/paseo/assets/steps-zh-CN.png) | ![Orca 中重试策略的修改前后对比](plugins/orca/assets/review-zh-CN.png) |

## 在 Paseo 和 Orca 中使用

Diff Replay 支持 macOS 和 Linux 的本地工作区。在运行 Agent 的机器上准备好 Git 和 Python 3.10 或更高版本，选择对应的平台插件即可。部分增强记录功能还需要 Node.js 20 或更高版本。

**从插件市场安装**：在 Paseo 的「设置 → 插件」中搜索 **Diff Replay**，选择 `cozooo/diffreplay` 安装。也可以运行 `paseo plugin install cozooo/diffreplay`。在 Orca 中搜索 **Diff Replay**，选择 `cozooo.diffreplay`。

插件在主机上运行 Git 和 Python，读取项目文件和 Agent 事件。撤销或恢复时，只处理你选定的文件，写入前需要确认预览。历史默认保存在主机的 `~/.diffreplay`，包含可恢复的文件内容，未单独加密。首次记录前请查看[隐私与排除设置](docs/storage.md)。

如果选择从源码安装，先在项目根目录运行 `npm run build`，再执行对应的命令：

| 平台 | 安装命令 | 打开方式 |
| --- | --- | --- |
| [Paseo 0.22.4 及以上](docs/paseo.md) | `paseo plugin install "$PWD/plugins/paseo"` | 左侧栏的 Diff Replay，或对话中的「审查差异」 |
| [Orca 1.4.295 及以上](docs/orca.md) | `orca plugin install "$PWD/plugins/orca" --json` | 右侧栏的 Diff Replay |

如果已有插件压缩包，可以跳过构建。解压后使用上表的安装命令，将路径换成解压出的插件目录。按平台提示启用插件并确认权限，随后新开一个 Agent。

在 Paseo 左侧栏点击 **Diff Replay** 打开项目总览；在 Orca 面板中点击「总览」。选择项目和工作树，打开「历史」或「最近一轮」。面板仅展示当前主机上可访问的工作区。其他本机项目可通过 `diffreplay add 目录` 加入 Web 总览。

## 第一次审查

1. 让 Agent 完成一次文件修改，在「历史」中选择刚结束的对话。
2. 选择文件，切换统一或并排视图。需要更多上下文时，可展开未改动的代码，或查看修改前后的完整文件。
3. 如果想知道某个修改来自哪次调用，选「查看步骤」，再从时间轴或列表选择工具。
4. 勾选几个文件，点「预览改动」集中查看当时的差异。要撤销这些改动，在预览页点「预览撤销」，核对结果后点「确认撤销」。

**撤销**会尽量保留同一文件中后续无关的编辑。**恢复文件**会用轮次或检查点中的版本替换该文件，后来的修改也会被替换。两者都支持预览和重做。详见[审查与恢复](docs/review.md)。

## 记录范围

- 每轮以指令开始前的文件为基准。工具编辑、Shell 命令、脚本和 Git 操作留下的文件变化都可以记录。
- 历史从启用记录后开始。无需提交代码，后续编辑、提交或切换分支不会改写已保存的差异。
- 不同后端提供的步骤信息不同。多个 Agent 同时工作时，无法确定来源的改动会标明归属未知或冲突。
- 默认会保存可用的步骤正文，包括命令、参数和输出。可在[步骤隐私设置](docs/steps.md#步骤内容与隐私)中了解如何关闭正文记录。

## Agent 支持

默认使用平台提供的记录能力。能否自动区分每一轮，取决于平台和 Agent 提供的信息。可在[兼容性列表](docs/backends.md)中查找对应的接入方式。

Paseo 默认记录内置 [Antigravity](docs/antigravity.md) 和 [Codex](docs/codex.md) 会话。使用独立终端时，可为两者分别安装原生插件。每个会话只用一种采集方式。

[历史与隐私设置](docs/storage.md) · [大文件与二进制文件](docs/large.md) · [常见问题](docs/faq.md)

## 许可

Diff Replay 使用 [Apache-2.0](LICENSE) 许可证。参见[版权声明](NOTICE)和[可选补丁的上游许可](patches/README.md)。
