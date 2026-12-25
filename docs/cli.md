# 命令行与本地 Web UI

**简体中文** · [English](en/cli.md)

不需要安装 Paseo 或 Orca。macOS 和 Linux 需要 Git、Python 3.10+、Node.js 20+ 和 npm。安装命令行工具后即可使用浏览器界面。

```sh
npm install -g https://github.com/CoZooo/DiffReplay/releases/download/v1.0.0/diffreplay-cli.tgz
diffreplay
```

从源码运行：在仓库根目录执行 `npm ci`、`npm run build`，然后运行 `node cli/index.mjs web --project /path/to/project`。需要全局命令时可使用 `npm install -g .`，并保留源码目录。

## 项目总览与项目差异

- 在项目目录运行 `diffreplay` 自动打开总览。只想打印访问链接时用 `diffreplay web --no-open`。默认使用本机随机端口，可加 `--port 8765`。链接包含本次访问凭证，请勿分享。按 Ctrl+C 停止服务。
- 在「项目与工作树」中搜索，按工作树选择「查看历史」或「工作区差异」。最近活动可直达当时的变更。项目页可切换 Turn 和 Step，比较检查点、预览恢复，或返回总览。
- 总览显示当前用户和[历史目录](storage.md)下登记的项目。首次打开工作树或收到新记录时会登记目录。也可以执行 `diffreplay add /path/to/project` 添加其他项目，再刷新总览。Git 工作树相互独立，子目录会归到所属工作树。历史只含已经采集的内容。
- 可用 `--project DIR` 或 `-p DIR` 指定项目。省略时使用当前目录。用 `--json` 获取结构化输出，`--lang zh` 或 `--lang en` 指定语言。

## 记录独立终端的任务

安装 CLI 不会自动接管其他程序。进入 Web「后端」选择工具，或者执行以下命令。例如：

```sh
diffreplay install codex
diffreplay status codex
```

在 Codex 的 `/hooks` 中核对并信任命令。重新打开 Agent，让它完成一次修改，再查看同一项目的历史。关闭浏览器不影响记录。

支持 `codex`、`claude`、`gemini`、`qwen-code`、`antigravity`、`opencode`（2.x）、`pi`、`omp`。启用会更新所选工具的用户配置；已有配置会备份至历史目录里的 `companions`，其中可能包含敏感数据。OpenCode、Pi 和 OMP 使用安装目录中的扩展。其他后端见[手动钩子](hooks.md)与 [ACP](acp.md)。同一会话只用一种采集方式，尤其不要同时安装 Antigravity 原生插件和命令钩子。

`diffreplay turn-only on` 停止保存新步骤。执行 `diffreplay turn-only off` 后从下一轮恢复。所有共用历史目录的客户端都会受到影响。

## 从终端审查和恢复

```sh
diffreplay overview
diffreplay history --backend codex
diffreplay history --file src/retry.ts
diffreplay turn TURN_ID
diffreplay steps TURN_ID
diffreplay step STEP_ID
diffreplay diff --layer staged
diffreplay checkpoint "Before refactor"
diffreplay checkpoints
diffreplay compare CHECKPOINT_A CHECKPOINT_B
```

将大写占位符换成输出中的 ID。以下命令只生成预览；选择需要的操作，核对文件和差异：

```sh
diffreplay revert TURN_ID --file src/retry.ts --hunk 1
diffreplay restore-file TURN_ID before src/retry.ts
diffreplay restore-file TURN_ID after src/retry.ts
diffreplay restore CHECKPOINT_ID
diffreplay operations
diffreplay redo OPERATION_ID
```

撤销会尽量保留后续无关修改。恢复会将选中范围直接替换为保存时的状态。用 `before` / `after` 分别恢复到该轮开始前或结束后。预览确认后执行 `diffreplay apply TOKEN --confirm`。写暂存区加 `--confirm-index`，删除未跟踪文件另加 `--confirm-untracked`。令牌仅在对应工作树有效，15 分钟过期。冲突或内容变化时需处理后重新预览。完整用法见 `diffreplay --help`。

## 更新与卸载

用 `diffreplay update` 更新全局 CLI 和 Web UI。重启 Web，再为需要更新的独立采集器重新执行 `diffreplay install 后端ID`。如果 Codex 命令发生变化，请重新核对信任。Paseo、Orca 与 agy 原生插件分别管理更新。

卸载前，逐个执行 `diffreplay uninstall 后端ID` 停用通过 CLI 或 Web 配置的采集器，再执行 `npm uninstall -g diffreplay`。这不会清除已保存的历史。

[首页](../README.md) · [审查与恢复](review.md) · [步骤与隐私](steps.md)
