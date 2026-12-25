# 命令行与本地 Web UI

**简体中文** · [English](en/cli.md)

不需要安装 Paseo 或 Orca。macOS 和 Linux 需要 Git、Python 3.10+、Node.js 20+ 和 npm。安装命令行工具后即可使用浏览器界面。

```sh
npm i -g diffreplay-cli
diffreplay
```

临时查看可运行 `npx diffreplay-cli`。需要长期启用采集器时，请使用全局安装，确保扩展路径稳定。

从源码运行：在仓库根目录执行 `npm ci`、`npm run build`，然后运行 `node cli/index.mjs web --project /path/to/project`。需要全局命令时可使用 `npm install -g .`，并保留源码目录。

## 项目总览与项目差异

- 在项目目录运行 `diffreplay` 自动打开总览。只想打印访问链接时用 `diffreplay web --no-open`。Web UI 仅监听本机 `127.0.0.1`，默认从 `11111` 开始，若占用则尝试 `11112`、`11113`，依次顺延。`--port N` 从指定端口开始顺延，`--port 0` 由系统随机分配。请使用终端显示的完整链接，链接包含访问凭证，请勿分享。按 Ctrl+C 停止服务。
- 在「项目与工作树」中搜索，按工作树选择「查看历史」或「工作区差异」。最近活动可直达当时的变更。项目页可切换 Turn 和 Step，比较检查点、预览恢复，或返回总览。
- 总览显示当前用户和[历史目录](storage.md)下登记的项目。首次打开工作树或收到新记录时会登记目录。也可以执行 `diffreplay add /path/to/project` 添加其他项目，再刷新总览。Git 工作树相互独立，子目录会归到所属工作树。历史只含已经采集的内容。
- 可用 `--project DIR` 或 `-p DIR` 指定项目。省略时使用当前目录。用 `--json` 获取结构化输出，`--lang zh` 或 `--lang en` 指定语言。

## 记录独立终端的任务

安装 CLI 不会自动接管其他程序。打开右上角的「设置」，选择要记录的工具。也可以用命令行，例如：

```sh
diffreplay install codex
diffreplay status codex
```

[Codex](codex.md) 和 [Antigravity](antigravity.md) 默认通过各自的插件系统安装。在 Codex 的 `/hooks` 中核对并信任命令。重启 Agent，完成一次文件修改，再查看同一项目的历史。关闭浏览器不影响记录。

命令行、Web 和 Agent 插件列表可核对同一份原生插件状态。若已有独立 CLI 托管的钩子，选择「切换为原生插件」，或运行 `diffreplay migrate codex`、`diffreplay migrate antigravity` 中对应的一条。Codex 首次切换时可能需要在 `/hooks` 信任后再次运行迁移。手工配置和其他宿主的钩子不会被自动移除。

其他可直接配置的后端包括 `claude`、`gemini`、`qwen-code`、`opencode`（2.x）、`pi` 和 `omp`。Diff Replay 修改已有用户配置前会备份至历史目录的 `companions`，其中可能包含敏感数据。OpenCode、Pi 和 OMP 使用安装目录中的扩展。更多接入方式见[手动钩子](hooks.md)与 [ACP](acp.md)。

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

用 `diffreplay update` 更新全局 CLI 和 Web UI。重启 Web，检查各后端的状态。原生插件由各自的 Agent 管理，更新 CLI 不会自动替换已安装的原生插件。Codex 的命令如有变化，请重新核对信任。其他独立采集器可重新执行 `diffreplay install 后端ID` 刷新配置。

卸载 CLI 前，逐个执行 `diffreplay uninstall 后端ID` 移除通过 CLI 或 Web 配置的采集器，再执行 `npm uninstall -g diffreplay-cli`。若插件由其他来源安装，请在对应 Agent 中管理。停用或卸载不会清除已保存的历史。

[首页](../README.md) · [审查与恢复](review.md) · [步骤与隐私](steps.md)
