# Agent 兼容性列表

**简体中文** · [English](en/backends.md)

独立终端可用 [CLI 和 Web UI](cli.md)。在宿主中使用时，先安装 [Paseo](paseo.md) 或 [Orca](orca.md) 的 DiffReplay 插件。如果已经能按轮次查看改动，就不需要额外设置。使用 [Antigravity](antigravity.md) 时，Paseo 默认接入，Orca 可在「后端」页启用增强记录。

用页面搜索查找后端 ID。不同平台可能使用不同的名称，例如 `droid` 和 `factory-droid`。填写设置时，以当前平台显示的 ID 为准。

- 表格列出平台提供的入口。「—」表示没有同名入口。能启动某个 Agent 不代表能自动区分它的每条指令。
- Orca 的「聊天」表示平台提供原生聊天入口。要逐轮记录，可能还需要启用对应后端的增强记录。只有允许修改本地启动命令的 Agent 才能使用 [ACP 配置](acp.md)。
- 如果找不到自定义 Agent，先尝试默认记录。也可以[手动观察终端或记录一次命令](hooks.md)，或在任务前后[创建检查点](review.md)。

| 后端 ID | Paseo | Orca | 可选记录方式 |
| --- | --- | --- | --- |
| `aider` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `amp` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `amp-acp` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `ante` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `antigravity` | 可用 | 终端、聊天 | [Antigravity](antigravity.md) |
| `aug` | — | 终端、聊天 | [自定义 ACP 启动命令](acp.md) |
| `auggie` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `autohand` | 可用 | 终端 | [自定义 ACP 启动命令](acp.md) |
| `claude` | 可用 | 终端、聊天 | [插件内设置](hooks.md) |
| `claude-agent-teams` | — | 终端 | [命令钩子](hooks.md) |
| `cline` | 可用 | 终端、聊天 | [自定义 ACP 启动命令](acp.md) |
| `codebuddy` | — | 终端、聊天 | [命令钩子](hooks.md) |
| `codebuddy-code` | 可用 | — | [命令钩子](hooks.md) |
| `codebuff` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `codewhale` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `codex` | 可用 | 终端、聊天 | [插件内设置](hooks.md) |
| `command-code` | — | 终端 | [命令钩子](hooks.md) |
| `continue` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `copilot` | 可用 | 终端、聊天 | [命令钩子](hooks.md) |
| `cortex-code` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `corust-agent` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `crow-cli` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `crush` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `cursor` | 可用 | 终端、聊天 | [命令钩子](hooks.md) |
| `deepagents` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `devin` | 可用 | 终端、聊天 | [命令钩子](hooks.md) |
| `dimcode` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `dirac` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `droid` | — | 终端、聊天 | [命令钩子](hooks.md) |
| `dsh` | — | 终端、聊天 | [命令钩子](hooks.md) |
| `factory-droid` | 可用 | — | [命令钩子](hooks.md) |
| `fast-agent` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `freebuff` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `fx` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `gemini` | 可用 | 终端、聊天 | [插件内设置](hooks.md) |
| `gjc` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `glm-acp-agent` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `goose` | 可用 | 终端、聊天 | [自定义 ACP 启动命令](acp.md) |
| `grok` | 可用 | 终端、聊天 | [命令钩子](hooks.md) |
| `hermes` | 可用 | 终端、聊天 | [自定义 ACP 启动命令](acp.md) |
| `hoplite` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `jcode` | — | 终端 | [命令钩子](hooks.md) |
| `junie` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `kilo` | 可用 | 终端、聊天 | [自定义 ACP 启动命令](acp.md) |
| `kimi` | 可用 | 终端、聊天 | [命令钩子](hooks.md) |
| `kiro` | 可用 | 终端、聊天 | [命令钩子](hooks.md) |
| `mimo-code` | — | 终端、聊天 | [自定义 ACP 启动命令](acp.md) |
| `minimax-code` | 可用 | 终端 | [自定义 ACP 启动命令](acp.md) |
| `minion-code` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `mistral-vibe` | 可用 | 终端 | [手动记录或单次任务](hooks.md) |
| `muse` | 可用 | 终端、聊天 | [命令钩子](hooks.md) |
| `nova` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `omp` | 可用 | 终端、聊天 | [Pi 或 OMP 扩展](pi.md) |
| `openclaude` | — | 终端 | [命令钩子](hooks.md) |
| `openclaw` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `opencode` | 可用 | 终端、聊天 | [OpenCode 2](opencode.md) |
| `opencode2` | — | 终端、聊天 | [OpenCode 2](opencode.md) |
| `pi` | 可用 | 终端、聊天 | [Pi 或 OMP 扩展](pi.md) |
| `poolside` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `prime-agent` | — | 终端 | [观察本机会话](pi.md) |
| `qoder` | 可用 | 终端 | [命令钩子](hooks.md) |
| `qoder-cn` | — | 终端、聊天 | [命令钩子](hooks.md) |
| `qwen-code` | 可用 | 终端、聊天 | [插件内设置](hooks.md) |
| `reasonix` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `rovo` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `sigit` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `stakpak` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `trae` | — | 终端 | [手动记录或单次任务](hooks.md) |
| `traecli` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `vtcode` | 可用 | — | [自定义 ACP 启动命令](acp.md) |
| `zcode` | — | 终端 | [命令钩子](hooks.md) |

[审查与恢复](review.md) · [常见问题](faq.md) · [返回首页](../README.md)
