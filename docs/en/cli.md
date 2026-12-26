# Command line and local Web UI

[简体中文](../cli.md) · **English**

Use the standalone CLI and browser without Paseo or Orca. On macOS or Linux, you’ll need Git, Python 3.10+, Node.js 20+ and npm.

Native Windows isn’t supported. With WSL, follow the Linux instructions and run the dependencies, agent and Diff Replay in the same distribution.

```sh
npm i -g diffreplay-cli
diffreplay
```

For a quick review, run `npx diffreplay-cli`. Use a global install for persistent capture so the extension paths stay stable.

From source, run `npm ci` and `npm run build` in the repository, followed by `node cli/index.mjs web --project /path/to/project`. To link a global command, use `npm install -g .` and keep the source directory in place.

## Overview and project history

- Run `diffreplay` in a project to open the overview. Use `diffreplay web --no-open` to print the URL without opening a browser. Web listens on `127.0.0.1` only. It starts at port `11111`, trying `11112`, `11113` and so on if needed. `--port N` starts that search at N. Use `--port 0` for a random port. Open the full URL from the terminal and keep it private: it includes an access token. Press Ctrl+C to stop.
- Search **Projects and worktrees** and choose **View history** or **Latest turn**. Expand a file in a turn or step diff to see the original edits. Choose **Preview file undo** for that file, or check several files and choose **Preview undo**. Review the result before choosing **Confirm undo**.
- Expand a file in a checkpoint to read its saved contents. To replace current files, check them and choose **Preview restore**. Review the diff before choosing **Confirm restore**.
- The overview lists projects registered for the current user and [history directory](storage.md). Opening a worktree or capturing changes registers the folder. To add another project, run `diffreplay add /path/to/project` and refresh. A Git subdirectory resolves to its worktree. Each worktree retains separate history.
- Pass `--project DIR` or `-p DIR` to select a project instead of the current directory. Use `--json` for structured results and `--lang en` or `--lang zh` to select a language.

## Record standalone agents

Installing the CLI alone does not activate capture. Select a tool under **Settings** in Web or use these commands, for example:

```sh
diffreplay install codex
diffreplay status codex
```

[Codex](codex.md) and [Antigravity](antigravity.md) install through their native plugin managers by default. Review and trust the commands in Codex’s `/hooks`. Restart the agent, make an edit and check history for that project. Capture continues after closing the browser.

To switch from CLI-managed hooks, choose **Switch to native plugin** or run `diffreplay migrate codex` or `diffreplay migrate antigravity`. Codex may ask you to review trust in `/hooks` and rerun the migration.

If Codex lists two sets of Diff Replay commands in `/hooks`, select **Combine duplicate hooks** under Codex in Web settings or run `diffreplay install codex`. Paseo and Orca can share the native plugin. Manually configured commands are preserved.

Other supported backends include `claude`, `gemini`, `qwen-code`, `opencode` (2.x), `pi` and `omp`. Diff Replay backs up existing user configuration files in the history folder’s `companions` directory before modifying them. These backups can contain sensitive data. OpenCode, Pi and OMP use extensions from the installation directory. See [manual hooks](hooks.md) and [ACP](acp.md) for other options.

Use `diffreplay turn-only on` to pause new step capture. Use `diffreplay turn-only off` to resume starting with the next turn. The setting affects all clients sharing the history folder.

## Search and MCP log

Open **Search** in Web and use the filters to find turns and steps by date, command, result or filename. Select a result to inspect the diff. Use **Operations → MCP log** to review the tools your agent called through MCP.

```sh
diffreplay search "retry" --file retry.ts
diffreplay search --command pytest --result timeout --since 2026-01-01 --until 2026-01-31
diffreplay audit
```

Results default to 50 per page. Use `--limit` for up to 100 results and `--offset` to skip earlier results. Dates use UTC. You can also pass ISO 8601 timestamps with a time zone or Unix milliseconds. For agent access to history, see [MCP and the project skill](mcp.md).

MCP defaults to read-only. With writes enabled, the agent must name each file, provide a reason and an explanation of 4–500 characters, then ask you to approve the preview. MCP restores reverse only that agent’s changes in the same session, newest first. Unclear authorship or a conflict in any file blocks the entire operation.

## Preview recorded changes in the terminal

```sh
diffreplay overview
diffreplay history --backend codex
diffreplay history --file src/retry.ts
diffreplay turn TURN_ID
diffreplay turn TURN_ID --file src/retry.ts
diffreplay steps TURN_ID
diffreplay step STEP_ID
diffreplay diff --session SESSION_ID --until TURN_ID
diffreplay diff --agent AGENT_ID --file src/retry.ts
diffreplay checkpoints
diffreplay state CHECKPOINT_ID --file src/retry.ts
diffreplay compare CHECKPOINT_A CHECKPOINT_B
```

Replace uppercase placeholders with IDs from the output. For `diff`, choose a range with `--turn`, `--step`, `--session` or `--agent`. Add `--file` to review one file. To save a checkpoint before refactoring, run `diffreplay checkpoint "Before refactor"`.

## Preview an undo, restore or redo

Suppose a turn changed the retry delay from 1 second to 2 seconds. The `turn` command shows the original edit (1 → 2 seconds). If the delay hasn’t changed since, `revert` shows the proposed undo (2 → 1 second). Only `apply` writes to the files.

Repeat `--file` to select up to 100 files. Use literal project-relative paths. Choose just one file for `--hunk`. The `restore-file` command takes a list of paths directly.

```sh
diffreplay revert TURN_ID --file src/retry.ts --file tests/retry.ts
diffreplay revert TURN_ID --file src/retry.ts --hunk 1
diffreplay restore-file TURN_ID before src/retry.ts tests/retry.ts
diffreplay restore-file TURN_ID after src/retry.ts
diffreplay restore CHECKPOINT_ID --file src/retry.ts --file tests/retry.ts
diffreplay operations
diffreplay redo OPERATION_ID
```

`revert` tries to keep unrelated later edits. `restore` replaces selected files with their checkpoint versions. For `restore-file`, choose `before` or `after` to restore them to the start or end of a turn. Use `operations` to find an operation ID. `redo` previews the files affected by that operation.

Apply the reviewed preview with `diffreplay apply TOKEN --confirm`. Add `--confirm-delete` if the preview deletes a file. Tokens are worktree-specific and expire in 15 minutes. Resolve conflicts and preview again if the file changes. See `diffreplay --help` for all commands.

## Update or uninstall

**Upgrading from 1.0.3:** That version’s `diffreplay update` only updates the CLI. Run it once or use `npm i -g diffreplay-cli@latest`, then use the new CLI to check for and install plugin updates:

```sh
diffreplay update --check
diffreplay update
```

Use `diffreplay update [cli|BACKEND] [--check]`. With `--check`, the command only checks versions and hook status. Omit it to install updates and see the resulting version numbers.

Both `diffreplay update` and `diffreplay update codex` also merge duplicate Diff Replay hooks registered by Paseo or Orca and the Codex plugin, even when the plugin is up to date. If prompted, review the commands in Codex’s `/hooks` and restart Codex after approving them.

| What to update | Command |
| --- | --- |
| CLI, Web and plugins managed by the CLI | `diffreplay update` |
| Just the CLI package, including Web | `diffreplay update cli` |
| One backend, such as OpenCode | `diffreplay update opencode` |

If the selected plugin requires a newer CLI, the command updates both. OpenCode, Pi and OMP extensions installed through the CLI use files in the CLI package directly. Restart the corresponding tool after updating the package.

In Web, choose **Settings → Software updates → Check for updates**. Update individual items or select **Update all**. Review the versions before confirming. After a CLI update, stop Web with Ctrl+C in its terminal and run `diffreplay` again.

Bulk updates include official Antigravity releases installed from GitHub, ZIP, CLI or Web. Modified or unverified installations are skipped. Update the Paseo and Orca plugins in their respective marketplaces.

Before removing the CLI, use `diffreplay uninstall BACKEND` for each recorder installed from the CLI or Web. Run `npm uninstall -g diffreplay-cli` to remove the global CLI. Manage plugins from other sources in their respective agents. Disabling or removing a recorder keeps saved history.

[Home](../../README.en.md) · [Review and recovery](review.md) · [Steps and privacy](steps.md)
