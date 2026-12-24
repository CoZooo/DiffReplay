# 在 Antigravity 中记录变更

**简体中文** · [English](en/antigravity.md)

先安装 [Paseo](paseo.md) 或 [Orca](orca.md) 的 DiffReplay 插件，再按使用方式选择：

| 使用方式 | 如何开始 |
| --- | --- |
| Paseo 内置 Antigravity | 新建 Agent，照常发送指令。完成后，在「本轮变更」卡片中点「审查差异」。 |
| Orca 终端 | 默认自动记录。打开右侧的「DiffReplay → 历史」查看。 |
| Orca 原生聊天 | 如果使用 Antigravity 默认配置，按下方步骤启用增强记录，再新建 Agent。 |

## 在 Orca 启用增强记录

如果终端里的快速修改偶尔漏记，也可以使用这个选项。

1. 打开 **DiffReplay → 后端**，选择 **Antigravity**。
2. 点击 **启用增强记录**，看到「增强记录已启用」后重新启动 Agent。
3. 等一轮任务完成，在「历史」里选择对应工作区，核对改动的文件。

这项设置也会记录使用同一份 `~/.gemini/config/hooks.json` 的外部 agy 会话。**已启用增强记录时，无需再安装独立插件。** 使用单独配置目录的账号不会自动生效。若原生聊天没有记录，可改用 Orca 终端，或在任务前后各建一个检查点进行比较。

要恢复默认记录，点击同一页面的 **停用增强记录**，再新建 Agent。若准备卸载 Orca 插件，请先停用增强记录。

## 只在外部终端运行 agy

仅当 agy 不由 Paseo 或 Orca 启动，且未启用上述增强记录时，才需要独立插件。使用解压后的 `antigravity` 目录，或在项目根目录运行 `npm run build` 后使用 `plugins/antigravity`。保留整个目录，确认终端可使用 Node.js、Python 和 Git。

将示例路径换成该目录的实际绝对路径：

```sh
agy plugin install "/绝对路径/antigravity"
```

重新打开 agy，在同一个工作区完成任务后，到 DiffReplay 查看历史。若后台任务仍在运行，最近几条消息可能合并为一轮。要停用，运行 `agy plugin disable diffreplay`，再重新打开 agy。
