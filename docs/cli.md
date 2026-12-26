# 命令行与本地 Web UI

**简体中文** · [English](en/cli.md)

不需要安装 Paseo 或 Orca。macOS 和 Linux 需要 Git、Python 3.10+、Node.js 20+ 和 npm。安装命令行工具后即可使用浏览器界面。

原生 Windows 暂不支持。使用 WSL 时，按 Linux 主机配置，在同一发行版中安装依赖、运行 Agent 和 Diff Replay。

```sh
npm i -g diffreplay-cli
diffreplay
```

临时查看可运行 `npx diffreplay-cli`。需要长期启用采集器时，请使用全局安装，确保扩展路径稳定。

从源码运行：在仓库根目录执行 `npm ci`、`npm run build`，然后运行 `node cli/index.mjs web --project /path/to/project`。需要全局命令时可使用 `npm install -g .`，并保留源码目录。

## 项目总览与历史

- 在项目目录运行 `diffreplay` 自动打开总览。只想打印访问链接时用 `diffreplay web --no-open`。Web UI 仅监听本机 `127.0.0.1`，默认从 `11111` 开始，若占用则尝试 `11112`、`11113`，依次顺延。`--port N` 从指定端口开始顺延，`--port 0` 由系统随机分配。请使用终端显示的完整链接，链接包含访问凭证，请勿分享。按 Ctrl+C 停止服务。
- 在「项目与工作树」中搜索，选择「查看历史」或「最近一轮」。在轮次或步骤的差异中展开文件，查看当时的修改。要撤销，点「预览撤销此文件」。也可以勾选多个文件，点「预览撤销」。核对结果后点「确认撤销」。
- 在检查点中展开文件，查看保存的版本。要替换当前文件，勾选后点「预览恢复」，核对差异后点「确认恢复」。
- 总览显示当前用户和[历史目录](storage.md)下登记的项目。首次打开工作树或收到新记录时会登记目录。也可以执行 `diffreplay add /path/to/project` 添加其他项目，再刷新总览。Git 工作树相互独立，子目录会归到所属工作树。历史只含已经采集的内容。
- 可用 `--project DIR` 或 `-p DIR` 指定项目。省略时使用当前目录。用 `--json` 获取结构化输出，`--lang zh` 或 `--lang en` 指定语言。

## 记录独立终端的任务

安装 CLI 不会自动接管其他程序。打开右上角的「设置」，选择要记录的工具。也可以用命令行，例如：

```sh
diffreplay install codex
diffreplay status codex
```

[Codex](codex.md) 和 [Antigravity](antigravity.md) 默认通过各自的插件系统安装。在 Codex 的 `/hooks` 中核对并信任命令。重启 Agent，完成一次文件修改，再查看同一项目的历史。关闭浏览器不影响记录。

若已有独立 CLI 托管的钩子，选择「切换为原生插件」，或运行 `diffreplay migrate codex`、`diffreplay migrate antigravity`。Codex 首次切换时可能需要在 `/hooks` 信任后再次运行迁移。

如果 Codex 的 `/hooks` 里有两套 Diff Replay 命令，打开 Web 设置中的 Codex，点「合并重复钩子」，或运行 `diffreplay install codex`。Paseo 和 Orca 可以共用原生插件，手动添加的命令会保留。

其他可直接配置的后端包括 `claude`、`gemini`、`qwen-code`、`opencode`（2.x）、`pi` 和 `omp`。Diff Replay 修改已有用户配置前会备份至历史目录的 `companions`，其中可能包含敏感数据。OpenCode、Pi 和 OMP 使用安装目录中的扩展。更多接入方式见[手动钩子](hooks.md)与 [ACP](acp.md)。

`diffreplay turn-only on` 停止保存新步骤。执行 `diffreplay turn-only off` 后从下一轮恢复。所有共用历史目录的客户端都会受到影响。

## 搜索与 MCP 记录

在 Web 的「搜索」中输入关键词，展开筛选条件，按时间、命令、结果或文件名查找轮次和步骤。选择结果查看对应差异。打开「操作 → MCP 记录」可以查看 Agent 经 MCP 调用过的工具。

```sh
diffreplay search "retry" --file retry.ts
diffreplay search --command pytest --result timeout --since 2026-01-01 --until 2026-01-31
diffreplay audit
```

每页默认显示 50 条结果，`--limit` 最多 100 条，`--offset` 指定跳过的条数。日期按 UTC 计算，也可使用带时区的 ISO 8601 时间或 Unix 毫秒时间戳。让 Agent 主动检索记录时，请参阅 [MCP 和 Skill](mcp.md)。

MCP 默认只读。允许写入后，Agent 仍需逐一列出要恢复的文件，提供原因和 4–500 个字符的说明，再由你确认预览。MCP 回溯只撤销同一会话中该 Agent 对指定文件的改动，从最近一轮往前处理。改动归属不明或存在冲突时，整组文件都无法应用。

## 从终端预览历史改动

```sh
diffreplay overview
diffreplay history --backend codex
diffreplay history --file src/retry.ts
diffreplay turn TURN_ID
diffreplay turn TURN_ID --file src/retry.ts
diffreplay steps TURN_ID
diffreplay step STEP_ID
diffreplay diff --session SESSION_ID --until TURN_ID
diffreplay diff --agent AGENT_ID --file src/retry.ts
diffreplay checkpoints
diffreplay state CHECKPOINT_ID --file src/retry.ts
diffreplay compare CHECKPOINT_A CHECKPOINT_B
```

将大写占位符换成输出中的 ID。`diff` 需要用 `--turn`、`--step`、`--session` 或 `--agent` 指定记录范围。加上 `--file` 可只看某个文件。要在重构前手动保存一个检查点，运行 `diffreplay checkpoint "重构前"`。

## 预览撤销、恢复或重做

例如，某轮把重试间隔从 1 秒改为 2 秒。`turn` 显示当时的改动（1 秒 → 2 秒）。如果间隔没有再改过，`revert` 显示撤销后的结果（2 秒 → 1 秒）。核对后执行 `apply` 才会写入。

重复使用 `--file` 选择多个文件，每次最多 100 个。填写项目内的相对路径，不支持通配符。使用 `--hunk` 时只能选择一个文件。`restore-file` 直接接收一组路径。

```sh
diffreplay revert TURN_ID --file src/retry.ts --file tests/retry.ts
diffreplay revert TURN_ID --file src/retry.ts --hunk 1
diffreplay restore-file TURN_ID before src/retry.ts tests/retry.ts
diffreplay restore-file TURN_ID after src/retry.ts
diffreplay restore CHECKPOINT_ID --file src/retry.ts --file tests/retry.ts
diffreplay operations
diffreplay redo OPERATION_ID
```

`revert` 尽量保留后续无关修改。`restore` 用检查点中保存的版本替换所选文件。`restore-file` 可以回到该轮开始前（`before`）或结束后（`after`）。用 `operations` 查找操作 ID，`redo` 预览之前操作涉及的文件。

核对预览后执行 `diffreplay apply TOKEN --confirm`。删除文件时还需加 `--confirm-delete`。令牌仅在对应工作树有效，15 分钟过期。发生冲突或文件内容变化时，处理后重新预览。完整用法见 `diffreplay --help`。

## 更新与卸载

**从 1.0.3 升级**：旧版 `diffreplay update` 只更新 CLI。先运行一次旧命令，或在终端执行 `npm i -g diffreplay-cli@latest`，再用新版 CLI 检查和更新插件：

```sh
diffreplay update --check
diffreplay update
```

命令格式为 `diffreplay update [cli|BACKEND] [--check]`。加上 `--check` 只检查版本和钩子状态。去掉它就会执行更新，成功后显示安装的版本号。

`diffreplay update` 和 `diffreplay update codex` 还会合并 Paseo 或 Orca 与 Codex 插件重复注册的 Diff Replay 钩子，即使版本已是最新。若提示需要信任，请在 Codex 的 `/hooks` 中核对命令，确认后重启 Codex。

| 要更新的内容 | 命令 |
| --- | --- |
| CLI、Web 和 CLI 管理的插件 | `diffreplay update` |
| 仅更新 CLI 包（含 Web） | `diffreplay update cli` |
| 指定后端，例如 OpenCode | `diffreplay update opencode` |

指定插件需要较新版本的 CLI 时，会一并更新 CLI。通过 CLI 安装的 OpenCode、Pi 和 OMP 扩展直接使用 CLI 包中的文件，更新后重启对应工具即可。

在 Web 的 **设置 → 软件更新** 中点「检查更新」，可逐项更新或点「全部更新」。确认页会列出将更新的版本。CLI 更新后，在启动 Web 的终端按 Ctrl+C，再运行 `diffreplay`。

从 GitHub、官方 ZIP、CLI 或 Web 安装的 Antigravity 正式版都可以批量更新。文件已修改或无法核实来源时会跳过。Paseo 和 Orca 插件请在各自的插件市场更新。

卸载 CLI 前，逐个执行 `diffreplay uninstall 后端ID` 移除通过 CLI 或 Web 配置的采集器，再执行 `npm uninstall -g diffreplay-cli`。若插件由其他来源安装，请在对应 Agent 中管理。停用或卸载不会清除已保存的历史。

[首页](../README.md) · [审查与恢复](review.md) · [步骤与隐私](steps.md)
