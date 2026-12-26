# 为命令行 Agent 记录变更

**简体中文** · [English](en/hooks.md)

独立运行 [Codex](codex.md) 或 [Antigravity](antigravity.md) 时，优先在 [Web 或 CLI](cli.md) 安装原生插件，不需要额外下载 Hooks 包。若要从独立 CLI 托管钩子切换，使用 `diffreplay migrate codex` 或 `diffreplay migrate antigravity`。

在 [Paseo](paseo.md) 或 [Orca](orca.md) 中使用时，先安装该平台的插件。新开一个 Agent，照常完成任务。如果历史里已经能按轮次查看变更，就不用额外配置。

如果多次输入被合在一起，或第一处改动没有记下来，可以启用该 Agent 的命令钩子。钩子让 Agent 自己通知 Diff Replay 何时开始和结束记录。**同一会话只选一种记录方式**，避免出现重复轮次。

## 从插件界面启用

| 使用场景 | 操作 |
| --- | --- |
| Paseo 中的 Claude Code、Gemini CLI、Qwen Code、Codex | 打开插件设置 → Diff Replay → 变更采集，在「CLI 采集」里找到后端，点「安装钩子」。 |
| Orca 中的上述后端 | 打开右侧栏 Diff Replay → 设置 → 后端，选择后端，点「启用增强记录」。 |
| Antigravity | Paseo 默认自动记录。Orca 终端可以直接使用；需要记录默认配置下的原生聊天时，见 [Antigravity 指南](antigravity.md)。 |

**如果在宿主中安装了 Codex 钩子**，先在 Codex 的 `/hooks` 中核对并信任 Diff Replay 命令，再回到 Paseo 点「已信任，启用」，或在 Orca 点「已在 /hooks 信任，切换到增强记录」。如果已有原生插件，先检查它的状态，不要再添加同一组钩子。

设置后重新打开 Agent。通过界面安装无需下载额外的命令钩子包。要停用，在同一处点「停用钩子」或「停用增强记录」；卸载插件前也可先这样移除配置。如果两端都启用了同一项，需分别停用。

## 手动配置其他后端

适用于没有安装按钮的后端、自定义配置目录或独立运行的 CLI。使用本机 macOS 或 Linux，并确保能运行 Node.js、Git 和 Python 3.10 及以上版本。

1. **准备工具。** 使用发行包时，解压 `diffreplay-hooks.zip`，将完整的 `hooks` 文件夹放在固定位置。使用源码时，在仓库根目录运行 `npm run build`，然后进入 `plugins/hooks`。以下命令均在包含 `hook.mjs` 的目录执行。
2. **选择后端。** 运行 `node hook.mjs --list` 查看可选 ID。再生成对应的配置。例如，Kimi 使用：

   ```sh
   node hook.mjs --config kimi
   ```

3. **合并配置。** 命令只显示配置片段。将它合并到当前 Agent 实际使用的配置文件中。先备份原文件；已有同名列表时追加新项，保留已有设置。不要用整段输出覆盖原配置。移动工具目录或更换 Node.js 路径后，需重新生成片段。
4. **选择记录来源。** 单独运行 CLI 时跳过这一步。若由 Paseo 或 Orca 启动，确认新配置可用后，在下表中的位置添加该后端的 ID 并保存。多个 ID 用英文逗号分隔，例如 `kimi,cursor`。保持其他已配置的 ID 不变。
5. **新开 Agent。** 在 Diff Replay 中选择与任务相同的工作树查看记录。

| 平台 | 已手动安装的后端填在哪里 |
| --- | --- |
| Paseo | 插件设置 → Diff Replay → 变更采集 → 已安装的独立采集器 → 委托的后端 ID |
| Orca | Diff Replay → 设置 → 独立安装的后端 |

常见的配置位置如下。具体名称以当前 CLI 所用的配置目录为准。

| 后端 ID | 配置位置 |
| --- | --- |
| `claude`、`claude-agent-teams`、`openclaude` | 对应的 `settings.json`，Claude Code 默认为 `~/.claude/settings.json` |
| `codex`、`cursor` | 各自的 `hooks.json`；Codex 默认为 `~/.codex/hooks.json`，仍需在 `/hooks` 中信任 |
| `gemini`、`qwen-code`、`qoder`、`qoder-cn`、`codebuddy`、`codebuddy-code` | 各自的 `settings.json` |
| `kimi`、`jcode` | 各自的 `config.toml`；Jcode 已有 `[hooks]` 时将命令并入该节 |
| `kiro` | Kiro CLI V3 的 `hooks` 目录，单独保存为 JSON 文件 |
| `copilot` | Copilot CLI 的版本 1 钩子配置文件 |
| `droid`、`factory-droid`、`grok`、`devin`、`command-code` | 该 CLI 配置中的 `hooks`。Droid 的 `hooks.json` 优先于 `settings.json` 中的同名设置 |
| `muse`、`dsh`、`zcode` | Muse 或 DSH 指定的钩子文件，或 ZCode 配置中的 `hooks` |
| `antigravity` | 默认 `~/.gemini/config/hooks.json`；如已安装原生插件或启用增强记录，不要再次添加 |

如果切换后没有记录，从插件的独立采集器列表移除该 ID，并重新打开 Agent，恢复默认记录。要完全停用手动配置，还需从 CLI 配置中移除添加的条目。没有明确写入证据的 Shell 或脚本改动仍可能标记为「来源未知」。

## 不支持钩子的命令

- **Orca 交互式终端**：展开「历史 → 手动观察终端」，选择本工作区的终端，执行任务前点「开始观察」，完成后点「结束观察」。这段时间内的工作树变更都会进入记录，不代表都来自该终端。
- **支持 ACP 的本地聊天**：如果可以自定义启动命令，按 [ACP 指南](acp.md) 逐轮记录。
- **一次运行完成的命令**：在目标项目目录执行以下命令，将脚本和程序路径换成实际位置，最后附上原命令所需的参数。

  ```sh
  node /path/to/hooks/task.mjs my-agent -- /path/to/my-agent
  ```

  `my-agent` 是历史中显示的后端名，`--` 后是实际命令。一次运行只生成一条记录，即使同一进程中有多次输入，也不会自动拆成多轮。

其他后端的选择见[后端接入表](backends.md)。
