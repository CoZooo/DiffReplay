# 让 Agent 查找历史改动和恢复文件

**简体中文** · [English](en/mcp.md)

请先[启用记录](cli.md)。接入 MCP 和 Skill 后，可以用两种方式查看同一轮改动：

- **「预览这轮对 `src/retry.ts` 的改动。」** Agent 展示当时的差异（修改前 → 修改后），不会生成写入令牌。
- **「预览撤销这轮对 `src/retry.ts` 的改动，保留我后来加的日志。」** Agent 展示撤销结果（当前版本 → 待写入版本）。确认应用后才会修改文件。

## 使用插件

如果已安装下面的插件，重启 Agent，在有记录的项目中试着问「用 Diff Replay 预览上一轮的改动」。默认只能查询历史。无需另装 CLI，也不必再运行 `skill install`。

| 插件 | 在哪里使用 |
| --- | --- |
| [Codex](codex.md)、[Antigravity](antigravity.md) | 原生插件提供 MCP 和 Skill。请从项目目录启动。 |
| [Paseo](paseo.md) | 支持 MCP 的交互式会话自动接入。可在插件设置的「MCP 与 Skill」中管理访问。 |
| [Orca](orca.md) | 在「Settings → MCP servers → From plugins」选择 Agent 和工作区。通过 MCP 提示词 `diffreplay` 查看 Skill。 |
| [OpenCode 2](opencode.md)、[Pi](pi.md) | 独立启动时由扩展提供 MCP 和 Skill。 |
| [OMP](pi.md) | 用 `/diffreplay` 调用 Skill，工具由扩展直接提供。 |

如果同一会话已有手动注册的服务或原生插件，只保留一个入口。查看 [Paseo](paseo.md) 或 [Orca](orca.md) 的接入设置，可以关闭重复的服务。

## 手动接入其他客户端

仅使用钩子采集、客户端没有插件或需要固定到指定项目时，可手动接入。安装 `diffreplay-cli`，进入项目根目录。以未安装原生插件的 Codex 为例：

```sh
diffreplay skill install --project "$PWD"
codex mcp add diffreplay -- diffreplay mcp --project "$PWD"
```

第一条命令将 Skill 安装到项目的 `.agents/skills/diffreplay/SKILL.md`，不会覆盖你改过的文件。第二条命令将服务注册到 Codex，并固定到该项目。打开会话后可以直接提问，或用 `$diffreplay` 选择 Skill。

如果采集时使用了自定义历史目录，请在设置了 `DIFFREPLAY_HOME` 的终端中用下面的命令替换第二条。否则 Codex 可能会查找默认目录，导致搜不到已记录的改动。

```sh
codex mcp add diffreplay --env "DIFFREPLAY_HOME=$DIFFREPLAY_HOME" -- diffreplay mcp --project "$PWD"
```

其他支持本地标准输入输出（stdio）的客户端可使用以下配置。将目录替换为项目根目录的绝对路径：

```json
{
  "mcpServers": {
    "diffreplay": {
      "command": "diffreplay",
      "args": ["mcp", "--project", "/path/to/project"]
    }
  }
}
```

客户端启动服务时使用的账号和历史目录需要与采集时一致。服务只访问启动时指定的项目。多个项目请分别配置，使用不同的服务名称。

## 搜索与审查

服务默认只读。可按文件、起止时间、命令、执行结果、轮次、Agent、会话、平台、后端、类型和状态组合筛选。搜索结果来自已保存的记录；未采集的命令和输出无法检索。

| 工具 | 用途 |
| --- | --- |
| `diffreplay_search` | 搜索轮次和步骤。例如 `{"file":"retry.ts","command":"pytest","since":"2026-01-01","until":"2026-01-31"}`。 |
| `diffreplay_view` | 用 `turnId`、`stepId` 或 `checkpoint` 查看记录。用相对路径 `path` 选择文件，查看轮次或步骤时可用 `side` 指定 `before` 或 `after`。 |
| `diffreplay_audit` | 查看该项目的 MCP 调用记录。 |

日期按 UTC 计算，也可使用带时区的 ISO 8601 时间或 Unix 毫秒时间戳。指定命令和结果时，两者须在同一步骤中匹配。检索命令和结果时，请使用不会泄露私密信息的片段。客户端可以将读取的历史内容提供给模型。

## 允许恢复文件

在 Paseo 的插件设置中开启「允许 Agent 撤销和恢复文件」。其他插件需让服务进程继承 `DIFFREPLAY_MCP_WRITE=1` 并重新启动，例如 `DIFFREPLAY_MCP_WRITE=1 codex`。手动注册的 CLI 服务则需在启动参数末尾加上 `--allow-write` 并重新连接。保留客户端的工具调用确认。

- `diffreplay_undo`：预览撤销某轮或某步骤对所选文件的修改。若要撤销单个片段，请指定一个 `path` 和从 1 开始的 `hunk` 编号。
- `diffreplay_restore`：预览跨轮次回溯的结果。从最近一轮往前，只撤销同一会话中该 Agent 对所选文件的改动。`before` 连同目标轮次一起撤销，`after` 保留目标轮次。无关的手动编辑会保留，结果可能与历史快照不同。
- `diffreplay_redo`：根据操作 ID 和文件路径，预览重做一次 MCP 操作。
- `diffreplay_apply`：用户确认预览后，在同一连接中提交预览令牌和 `confirm: true`。删除文件还需要单独确认并传入 `confirmDelete: true`。

使用 `path` 选择单个文件，或使用 `paths` 一次指定最多 100 个文件，例如 `{"paths":["src/retry.ts","tests/retry.ts"]}`。必须逐一列出项目内的相对路径，不支持通配符，也不能一键回退整个项目。只要有一个文件的改动归属不明或存在冲突，这次预览就无法应用。请先核对历史差异，再重新预览。

预览撤销、恢复或重做时，必须提供原因 `reason` 和 4–500 个字符的说明 `explanation`。例如，用户要求保留自己的修改、撤销某轮中对实现和测试的改动时，Agent 可以先调用 `diffreplay_undo`：

```json
{
  "turnId": "用搜索结果中的轮次 ID 替换",
  "paths": ["src/retry.ts", "tests/retry.ts"],
  "reason": "user_request",
  "explanation": "用户要求撤销这轮的重试逻辑和对应测试，保留后续手动添加的日志。"
}
```

没有明确的用户请求时，Agent 只能根据历史记录提出恢复建议。从目标轮次起，每个选中的文件都必须符合所选条件：至少 3 轮改动（`long_range`）、至少 2 个失败步骤（`repeated_errors`），或至少 1 个能说明回归的失败步骤（`regression`）。重做需要用户明确要求。确认恢复后，可以让 Agent 在这个版本上重新修改并验证。

在 Web 或 Orca 的 **操作 → MCP 记录** 中查看调用时间、工具、结果和相关文件，也可以运行 `diffreplay audit`。开启文件写入时，请在客户端保留人工确认步骤。

[命令行与 Web](cli.md) · [审查与恢复](review.md) · [隐私与排除设置](storage.md)
