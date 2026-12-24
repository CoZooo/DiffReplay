# DiffReplay for Orca

[简体中文](../orca.md) · **English**

Open **DiffReplay** in the right sidebar and choose a local worktree. By default, DiffReplay records terminal tasks that Orca can identify. Native chat support varies by backend.

## Mode and language

The panel opens in **Turn** mode for history, checkpoint comparisons and undo. **Step** is a placeholder and doesn’t yet record or display individual steps. Select **Back to Turn** to continue reviewing. Use the **English / 中文** button at the top of the panel to switch languages.

## Install

You’ll need Orca 1.4.295 or later, Git and Python 3.10 or later. Turn on plugins in **Settings → Plugins**, then choose one installation method. On Linux, use `orca-ide` in place of `orca` if that’s the name of your Orca CLI.

**From a release:** Extract `diffreplay-orca.zip`. In the directory containing the extracted `orca` folder, run:

```sh
orca plugin install "$PWD/orca" --json
```

**From source:** Run these commands from the repository root:

```sh
npm run build
orca plugin install "$PWD/plugins/orca" --json
```

If Orca reports `approval_required`, review the requested permissions and run the full confirmation command Orca provides for this installation. Run `orca plugin list --json` to confirm installation and note the plugin ID. Replace `local.diffreplay` below if yours differs.

## Review a task

1. Start a terminal agent in a local workspace and have it make a small change. Open **DiffReplay → History**, refresh and select **Turn** on that entry.
2. Choose **Session** for cumulative changes. The **…** menu offers **Session through this turn** and **View agent changes**. You can also filter by repository-relative file path.
3. Open **Workspace** to see staged, unstaged and untracked changes. Expand a file to switch between unified and side-by-side views, expand unchanged lines or read the full file. The file menu also opens its history.
4. In **Checkpoints**, select **Create** to save the current state. Choose a start and end point to compare versions, or select **View files** to browse the saved working tree and staging area.

**No automatic history?** Open **History → Manual capture**, choose a terminal and select **Start capture** before the task. Select **End capture** when it finishes. This records the net change across the whole worktree, including edits from other terminals and people. Use only one capture method per task.

## Revert and restore

- **Revert** a hunk, file or range to remove its changes while preserving unrelated later edits where possible. Unstaging a change in **Workspace** affects only the staging area.
- In **Checkpoints**, choose **Restore this version**. To restore just one file, open **View files**, select **Worktree** or **Git index**, then choose **Restore file**.
- Check the paths and contents in the preview. Resolve or skip conflicts before confirming. Changes to the staging area require explicit approval. Deleting untracked files requires a second confirmation. To bring a reverted change back, open **Redo** and preview the operation.

## Optional enhanced capture

Open **DiffReplay → Backends**, select a tool and choose **Enable enhanced capture**. This updates the tool’s user configuration. Start a new agent afterward.

- **Antigravity:** Enable this for native chats that use the default configuration. Other sessions using the same configuration are also recorded, including sessions outside Orca. See [Antigravity](antigravity.md).
- **Claude Code, Gemini CLI and Qwen Code:** The setting takes effect in new agents. For **Codex**, first trust the commands in `/hooks`, then select **I trusted it in /hooks — enable capture**.
- **OpenCode and other external trackers:** [Install the tracker](backends.md) first. Switching the capture source doesn’t install it.

## Troubleshooting and removal

**Missing or combined turns:** Check your worktree, clear the filters and refresh. History starts when you enable capture. Some terminals and chats can’t distinguish prompts. Try enhanced capture or save checkpoints before and after the task. Only available local worktrees appear in the panel.

**Plugin won’t load:** Check that plugins are enabled, then run `orca plugin logs local.diffreplay --json`.

**Disable or uninstall:** First choose **Disable enhanced capture** under **Backends** for each tool you enabled. Run `orca plugin disable local.diffreplay --json` to disable the plugin or `orca plugin uninstall local.diffreplay --json` to uninstall it. [Saved history](storage.md) stays on disk.

[Home](../../README.en.md)
