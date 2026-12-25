# Agent compatibility

[简体中文](../backends.md) · **English**

Standalone terminals can use [CLI and Web](cli.md). For use in a host, install DiffReplay for [Paseo](paseo.md) or [Orca](orca.md) first. If you can already review changes one turn at a time, no extra setup is needed. For [Antigravity](antigravity.md), Paseo captures changes by default. In Orca, you can enable enhanced capture under **Backends**.

Search this page for your backend ID. The same tool can have different names on different platforms, such as `droid` and `factory-droid`. Use the ID shown on your platform.

- The table shows where you can launch each agent. A dash means the platform has no entry with that ID. Some agents can start tasks without reporting each prompt separately.
- **Chat** means Orca offers a native chat interface. Capturing each turn may require enhanced capture. The [ACP setup](acp.md) works only if you can customize the local launch command.
- If your custom agent isn't listed, try default capture first. You can also [capture a terminal session or a single command](hooks.md), or [save checkpoints](review.md) before and after the task.

| Backend ID | Paseo | Orca | Optional capture method |
| --- | --- | --- | --- |
| `aider` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `amp` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `amp-acp` | Available | — | [Custom ACP command](acp.md) |
| `ante` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `antigravity` | Available | Terminal, Chat | [Antigravity](antigravity.md) |
| `aug` | — | Terminal, Chat | [Custom ACP command](acp.md) |
| `auggie` | Available | — | [Custom ACP command](acp.md) |
| `autohand` | Available | Terminal | [Custom ACP command](acp.md) |
| `claude` | Available | Terminal, Chat | [DiffReplay settings](hooks.md) |
| `claude-agent-teams` | — | Terminal | [Command hooks](hooks.md) |
| `cline` | Available | Terminal, Chat | [Custom ACP command](acp.md) |
| `codebuddy` | — | Terminal, Chat | [Command hooks](hooks.md) |
| `codebuddy-code` | Available | — | [Command hooks](hooks.md) |
| `codebuff` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `codewhale` | Available | — | [Custom ACP command](acp.md) |
| `codex` | Available | Terminal, Chat | [DiffReplay settings](hooks.md) |
| `command-code` | — | Terminal | [Command hooks](hooks.md) |
| `continue` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `copilot` | Available | Terminal, Chat | [Command hooks](hooks.md) |
| `cortex-code` | Available | — | [Custom ACP command](acp.md) |
| `corust-agent` | Available | — | [Custom ACP command](acp.md) |
| `crow-cli` | Available | — | [Custom ACP command](acp.md) |
| `crush` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `cursor` | Available | Terminal, Chat | [Command hooks](hooks.md) |
| `deepagents` | Available | — | [Custom ACP command](acp.md) |
| `devin` | Available | Terminal, Chat | [Command hooks](hooks.md) |
| `dimcode` | Available | — | [Custom ACP command](acp.md) |
| `dirac` | Available | — | [Custom ACP command](acp.md) |
| `droid` | — | Terminal, Chat | [Command hooks](hooks.md) |
| `dsh` | — | Terminal, Chat | [Command hooks](hooks.md) |
| `factory-droid` | Available | — | [Command hooks](hooks.md) |
| `fast-agent` | Available | — | [Custom ACP command](acp.md) |
| `freebuff` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `fx` | Available | — | [Custom ACP command](acp.md) |
| `gemini` | Available | Terminal, Chat | [DiffReplay settings](hooks.md) |
| `gjc` | Available | — | [Custom ACP command](acp.md) |
| `glm-acp-agent` | Available | — | [Custom ACP command](acp.md) |
| `goose` | Available | Terminal, Chat | [Custom ACP command](acp.md) |
| `grok` | Available | Terminal, Chat | [Command hooks](hooks.md) |
| `hermes` | Available | Terminal, Chat | [Custom ACP command](acp.md) |
| `hoplite` | Available | — | [Custom ACP command](acp.md) |
| `jcode` | — | Terminal | [Command hooks](hooks.md) |
| `junie` | Available | — | [Custom ACP command](acp.md) |
| `kilo` | Available | Terminal, Chat | [Custom ACP command](acp.md) |
| `kimi` | Available | Terminal, Chat | [Command hooks](hooks.md) |
| `kiro` | Available | Terminal, Chat | [Command hooks](hooks.md) |
| `mimo-code` | — | Terminal, Chat | [Custom ACP command](acp.md) |
| `minimax-code` | Available | Terminal | [Custom ACP command](acp.md) |
| `minion-code` | Available | — | [Custom ACP command](acp.md) |
| `mistral-vibe` | Available | Terminal | [Manual capture or a single task](hooks.md) |
| `muse` | Available | Terminal, Chat | [Command hooks](hooks.md) |
| `nova` | Available | — | [Custom ACP command](acp.md) |
| `omp` | Available | Terminal, Chat | [Pi or OMP extension](pi.md) |
| `openclaude` | — | Terminal | [Command hooks](hooks.md) |
| `openclaw` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `opencode` | Available | Terminal, Chat | [OpenCode 2](opencode.md) |
| `opencode2` | — | Terminal, Chat | [OpenCode 2](opencode.md) |
| `pi` | Available | Terminal, Chat | [Pi or OMP extension](pi.md) |
| `poolside` | Available | — | [Custom ACP command](acp.md) |
| `prime-agent` | — | Terminal | [Follow a local session](pi.md) |
| `qoder` | Available | Terminal | [Command hooks](hooks.md) |
| `qoder-cn` | — | Terminal, Chat | [Command hooks](hooks.md) |
| `qwen-code` | Available | Terminal, Chat | [DiffReplay settings](hooks.md) |
| `reasonix` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `rovo` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `sigit` | Available | — | [Custom ACP command](acp.md) |
| `stakpak` | Available | — | [Custom ACP command](acp.md) |
| `trae` | — | Terminal | [Manual capture or a single task](hooks.md) |
| `traecli` | Available | — | [Custom ACP command](acp.md) |
| `vtcode` | Available | — | [Custom ACP command](acp.md) |
| `zcode` | — | Terminal | [Command hooks](hooks.md) |

[Review and recovery](review.md) · [FAQ](faq.md) · [Home](../../README.en.md)
