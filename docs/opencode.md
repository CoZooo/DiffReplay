# 在 OpenCode 中记录变更

**简体中文** · [English](en/opencode.md)

独立使用 OpenCode 2 时，安装 [CLI](cli.md) 后执行 `diffreplay install opencode` 并重启。也可在 Web 右上角的「设置」启用，完成后无需再按下文手工安装。

安装 [Paseo](paseo.md) 或 [Orca](orca.md) 的 Diff Replay 插件后，新建 Agent 即可开始记录。先在 Diff Replay 的「历史」中查看结果。

如果希望按 OpenCode 自己的会话和消息查看修改，或还要记录终端里独立运行的任务，可以再安装 **OpenCode 2 插件**。使用 OpenCode 1 时，请保留默认记录方式。

## 安装 OpenCode 2 插件

1. 在运行 OpenCode 的机器上保留解压后的 `opencode` 目录。使用源码时，在项目根目录运行 `npm run build`，使用 `plugins/opencode` 目录。
2. 打开 OpenCode 使用的 `opencode.json` 或 `opencode.jsonc`，把该目录的绝对路径追加到 `plugins` 列表。保留其他插件和设置。示例：

   ```json
   {
     "plugins": ["/绝对路径/opencode"]
   }
   ```

3. 重新启动 OpenCode。先在独立终端中让它完成一次小改动，确认同一工作区的 Diff Replay 历史中能看到这轮修改。若没有记录，先检查服务器和终端是否使用同一份配置、同一工作树和[历史目录](storage.md)。

## 查询历史

在项目目录独立启动 OpenCode 2 时，插件会注册 [MCP 和 Skill](mcp.md)。试着问「用 Diff Replay 查找上次修改重试间隔的步骤」。默认只读；如需让 Agent 撤销或恢复文件，用 `DIFFREPLAY_MCP_WRITE=1 opencode` 启动。由 Paseo 或 Orca 管理的会话沿用宿主配置。

## 切换记录方式

**确认插件能独立记录后，再切换。** 下面的设置只决定由谁记录，不会安装 OpenCode 插件。两边都使用时分别设置，避免同一任务记录两次。

| 平台 | 改用 OpenCode 插件 | 恢复默认记录 |
| --- | --- | --- |
| Paseo | 在 Diff Replay 插件设置的「变更采集 → 已安装的独立采集器」中，把 `opencode` 加入「委托的后端 ID」，点击「保存」。 | 移除 `opencode` 并保存，保留列表中的其他后端。 |
| Orca | 打开「Diff Replay → 设置 → 独立安装的后端」，点「改用已安装的 OpenCode 插件」。 | 在同一位置点「恢复 Orca 记录 OpenCode」。 |

切换后请新建或重新打开 Agent。若要完全停用独立插件，同时从 OpenCode 的 `plugins` 列表移除刚才添加的路径，并重启 OpenCode。

排队后取消的消息不会生成记录。多条消息被一起处理时，改动可能集中在最后一条消息下。如果对话中没有对应入口，可到工作区历史里按会话查找。
