# Command line and local Web UI

[简体中文](../cli.md) · **English**

Use the standalone CLI and browser without Paseo or Orca. On macOS or Linux, you’ll need Git, Python 3.10+, Node.js 20+ and npm.

```sh
npm i -g diffreplay-cli
diffreplay
```

For a quick review, run `npx diffreplay-cli`. Use a global install for persistent capture so the extension paths stay stable.

From source, run `npm ci` and `npm run build` in the repository, followed by `node cli/index.mjs web --project /path/to/project`. To link a global command, use `npm install -g .` and keep the source directory in place.

## Overview and project diffs

- Run `diffreplay` in a project to open the overview. Use `diffreplay web --no-open` to print the URL without opening a browser. Web listens on `127.0.0.1` only. It starts at port `11111`, trying `11112`, `11113` and so on if needed. `--port N` starts that search at N. Use `--port 0` for a random port. Open the full URL from the terminal and keep it private: it includes an access token. Press Ctrl+C to stop.
- Search **Projects and worktrees** and choose **View history** or **Workspace diff**. Open a recent turn to see its changes. In a worktree, switch between Turn and Step, compare checkpoints, preview recovery or return to the overview.
- The overview lists projects registered for the current user and [history directory](storage.md). Opening a worktree or capturing changes registers the folder. To add another project, run `diffreplay add /path/to/project` and refresh. A Git subdirectory resolves to its worktree. Each worktree retains separate history.
- Pass `--project DIR` or `-p DIR` to select a project instead of the current directory. Use `--json` for structured results and `--lang en` or `--lang zh` to select a language.

## Record standalone agents

Installing the CLI alone does not activate capture. Select a tool under **Settings** in Web or use these commands, for example:

```sh
diffreplay install codex
diffreplay status codex
```

[Codex](codex.md) and [Antigravity](antigravity.md) install through their native plugin managers by default. Review and trust the commands in Codex’s `/hooks`. Restart the agent, make an edit and check history for that project. Capture continues after closing the browser.

The CLI, Web and your agent’s plugin list reflect the same native installation. To switch from previous CLI-managed hooks, choose **Switch to native plugin** or run `diffreplay migrate codex` or `diffreplay migrate antigravity` as appropriate. Codex may ask you to review trust in `/hooks` and rerun the migration. Manual entries and hooks used by other hosts are preserved.

Other supported backends include `claude`, `gemini`, `qwen-code`, `opencode` (2.x), `pi` and `omp`. Diff Replay backs up existing user configuration files in the history folder’s `companions` directory before modifying them. These backups can contain sensitive data. OpenCode, Pi and OMP use extensions from the installation directory. See [manual hooks](hooks.md) and [ACP](acp.md) for other options.

Use `diffreplay turn-only on` to pause new step capture. Use `diffreplay turn-only off` to resume starting with the next turn. The setting affects all clients sharing the history folder.

## Review and recover in the terminal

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

Replace uppercase placeholders with IDs from the output. Choose one of the following previews and review its effects:

```sh
diffreplay revert TURN_ID --file src/retry.ts --hunk 1
diffreplay restore-file TURN_ID before src/retry.ts
diffreplay restore-file TURN_ID after src/retry.ts
diffreplay restore CHECKPOINT_ID
diffreplay operations
diffreplay redo OPERATION_ID
```

Revert tries to keep unrelated later edits. Restore replaces the selected scope with the version at the checkpoint. Choose `before` or `after` to restore the file as it was before or after that turn. Apply a reviewed preview with `diffreplay apply TOKEN --confirm`. Add `--confirm-index` for index writes and `--confirm-untracked` to confirm deletion of untracked files. Tokens are worktree-specific and expire in 15 minutes. Resolve conflicts and preview again when files change. See `diffreplay --help` for all commands.

## Update or uninstall

Run `diffreplay update` to update the global CLI and Web UI. Restart Web and check each backend. Updating the CLI does not automatically replace native plugins. Manage them in the corresponding agent and review trust if Codex commands change. Rerun `diffreplay install BACKEND` to refresh other standalone recorders.

Before removing the CLI, use `diffreplay uninstall BACKEND` for each recorder installed from the CLI or Web. Run `npm uninstall -g diffreplay-cli` to remove the global CLI. Manage plugins from other sources in their respective agents. Disabling or removing a recorder keeps saved history.

[Home](../../README.en.md) · [Review and recovery](review.md) · [Steps and privacy](steps.md)
