# 在 Pi、OMP 和 Prime Agent 中记录变更

**简体中文** · [English](en/pi.md)

使用独立终端时，在 [Web 或 CLI](cli.md) 运行 `diffreplay install pi` 或 `diffreplay install omp`，随后重开对应工具。已用此方式配置时无需手动添加扩展。

先安装 [Paseo](paseo.md) 或 [Orca](orca.md) 的 Diff Replay 插件。用 Pi 或 OMP 时，新建 Agent 即可开始记录；用 Prime Agent 时，优先使用 Orca 终端。若只需要比较任务前后的文件，也可以[手动创建检查点](../README.md)。

下面的独立记录方式按需选择。使用解压后的 `pi` 目录，或在项目根目录运行 `npm run build` 后使用 `plugins/pi`。保留整个目录，将示例中的 `/绝对路径/pi` 换成它的实际位置。

## Pi 和 Oh My Pi（OMP）

如果还想记录独立终端中的任务，或希望按后端自己的会话查看修改，可为实际使用的工具添加扩展。已有 `extensions` 列表时只追加一项，保留其他设置。

**Pi**：在 `~/.pi/agent/settings.json` 中添加：

```json
{
  "extensions": ["/绝对路径/pi/index.ts"]
}
```

**OMP**：在 `~/.omp/agent/config.yml` 中添加：

```yaml
extensions:
  - "/绝对路径/pi/omp.ts"
```

若使用单独的配置目录或账号，请修改该账号的配置。先在独立终端重开对应工具，完成一次小改动，确认同一工作区的 Diff Replay 历史中能看到这一轮。

### 在终端里查历史

独立终端中的扩展自带 [MCP 和 Skill](mcp.md)，默认只能查看当前项目的记录。无需另行安装 Skill。

- **Pi**：在会话中用 `/mcp` 查看 `diffreplay`，或输入 `/skill:diffreplay 上次重试测试通过时，哪些文件改了？`。若已在 `mcp.json` 配置同名服务，Pi 优先使用该配置。
- **OMP**：输入 `/diffreplay 找到修改重试间隔的步骤，预览修改前后的差异`。OMP 19.4.5 通过扩展工具提供同样的查询和恢复能力，服务不会单独出现在 MCP 列表中。

需要撤销、恢复或重做时，用 `DIFFREPLAY_MCP_WRITE=1 pi` 或 `DIFFREPLAY_MCP_WRITE=1 omp` 启动新会话。请核对预览并保留工具调用确认。直接重启工具即可回到默认只读模式。从 Paseo 或 Orca 启动并由宿主管理的会话沿用宿主配置。

### 避免重复记录

确认扩展生效后，在使用的平台中添加对应后端 ID：Pi 填 `pi`，OMP 填 `omp`，两者都已配置才填 `pi,omp`。保留其他 ID，用英文逗号分隔。

- **Paseo**：打开 Diff Replay 插件设置的「变更采集 → 已安装的独立采集器」，在「委托的后端 ID」中添加并保存。
- **Orca**：打开「Diff Replay → 设置 → 独立安装的后端」，在后端 ID 列表中添加并保存。

重新启动 Agent 后生效。要停用扩展，从平台列表移除对应 ID，再从工具的 `extensions` 列表移除刚才添加的路径，重开 Agent。

## Prime Agent：单独观察一个会话

独立运行 Prime Agent 时，可以在另一终端观察一个本机会话。只在该会话没有其他记录来源时使用。**不建议为单个会话关闭整个 Prime Agent 的默认记录。**

1. 在 Prime Agent 的工作目录打开终端。将示例中的 `/套接字路径` 换成 Prime Agent 的本地守护进程套接字，列出当前目录的会话：

   ```sh
   node "/绝对路径/pi/prime.mjs" --socket "/套接字路径"
   ```

2. 将上一步的 `activeSessionId` 填到下面的命令中：

   ```sh
   node "/绝对路径/pi/prime.mjs" --socket "/套接字路径" --session "会话ID"
   ```

3. 看到 `attached` 后，保持终端打开，再到 Prime Agent 发送指令。按 Ctrl+C 停止观察。

已设置 `PRIME_AGENT_DAEMON_SOCKET` 时，两条命令都可以省略 `--socket` 及其参数。切换会话或连接中断后需要重新连接。观察开始前的操作无法补录；很快完成的修改也可能漏记。连接不兼容时，改用 Orca 终端或手动检查点。
