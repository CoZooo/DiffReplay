# 通过 ACP 逐轮记录本地聊天

**简体中文** · [English](en/acp.md)

先在 [Paseo](paseo.md) 或 [Orca](orca.md) 中使用 DiffReplay。若历史已能分轮，保留默认设置即可。Claude Code、Gemini CLI、Qwen Code 和 Codex 可优先从[插件界面启用增强记录](hooks.md)。[Antigravity](antigravity.md) 在 Paseo 中默认接入，Orca 中可直接点「启用增强记录」。

本页适合**能修改启动命令、通过标准输入输出（stdio）运行 ACP 的本地 Agent**。例如，想让 Kimi 在收到每条消息前保存工作区状态，但没有为它设置命令钩子。请选择以下一个平台的配置；同一个会话不要同时启用 ACP 代理和命令钩子。

## 准备命令

使用发行包时，解压 `diffreplay-hooks.zip`，保留整个 `hooks` 文件夹。使用源码时，在仓库根目录运行 `npm run build`，工具位于 `plugins/hooks`。启动 Agent 的机器需要 Node.js、Git 和 Python 3.10 及以上版本。

以下示例用 Kimi。先确定三个绝对路径：Node.js、`acp.mjs` 和 Kimi。可在终端运行 `command -v node` 和 `command -v kimi` 查找程序。示例中的 `/path/to/hooks/acp.mjs` 指向解压目录；从源码运行时改为仓库中的 `plugins/hooks/acp.mjs` 的绝对路径。

## Paseo：新增一个可选的 Kimi 入口

1. 打开 Paseo 使用的配置文件，默认为 `~/.paseo/config.json`。将下列 `kimi-tracked` 条目合并到 `agents.providers` 中，替换三个示例路径。保留已有的其他设置。

   ```json
   {
     "agents": {
       "providers": {
         "kimi-tracked": {
           "extends": "acp",
           "label": "Kimi · DiffReplay",
           "command": [
             "/path/to/node", "/path/to/hooks/acp.mjs",
             "--platform", "paseo", "--backend", "kimi-tracked", "--",
             "/path/to/kimi", "acp"
           ]
         }
       }
     }
   }
   ```

2. 运行 `paseo reload`，重新加载配置。
3. 在插件设置 → DiffReplay → 变更采集 → 已安装的独立采集器中，将 `kimi-tracked` 加入「委托的后端 ID」并保存。已有其他 ID 时用英文逗号分隔。
4. 新建 Agent，选择 **Kimi · DiffReplay**。原有 Kimi 入口保留，仍可按原方式使用。

## Orca：修改 Kimi 的聊天启动命令

1. 记下 Kimi 原来的 **Command**，然后将它改为下面这一行，替换三个示例路径：

   ```text
   /path/to/node /path/to/hooks/acp.mjs --platform orca --backend kimi --only acp -- /path/to/kimi
   ```

   Orca 会自动追加 `acp`，末尾无需再写一次。`--only acp` 表示只记录以 ACP 模式启动的聊天，普通 Kimi 终端不经过这套记录方式。

2. 如果只使用 Kimi 的 ACP 聊天，在 **DiffReplay → 后端 → 独立安装的后端** 添加 `kimi` 并保存。这个选项会同时关闭该后端的普通终端自动记录；如果还要使用 Kimi 终端，请保留终端默认记录。
3. 新开 Kimi 聊天。在 DiffReplay 的「历史」中选择相同的工作树查看变更。

Kiro 和 DSH 的 Orca 聊天不采用这项自定义命令。请改用[命令钩子](hooks.md)，不要按此示例关闭它们的默认记录。

## 其他 Agent 和常见问题

要换成其他支持 ACP 的 Agent，使用它自己的启动命令和后端 ID。以下是通用格式，方括号表示可选参数：

```text
node /path/to/hooks/acp.mjs --platform 平台 --backend 后端ID [--only 启动参数] -- 程序 [参数...]
```

- **启动参数不同**：如果 Agent 以 `--acp` 进入聊天模式，可用 `--only --acp`。如果平台不会补上启动参数，必须在 `--` 后写出完整命令。
- **没有记录**：确认新会话使用了修改后的入口，Agent 与插件在同一台机器、同一用户和同一工作树下运行。该方式不适用于 HTTP 或 WebSocket 连接。
- **记录重复**：检查是否同时开启了该后端的命令钩子或其他记录方式。部分 Agent 会把中途追加的指令作为独立一轮，两轮时间可能重叠。
- **恢复原状**：Paseo 改回原 Provider，或将 Orca 的 Command 改回先前的值；移除新增的委托 ID 并重新打开 Agent。已有历史仍可查看。
