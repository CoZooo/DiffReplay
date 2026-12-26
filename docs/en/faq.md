# Frequently asked questions

[简体中文](../faq.md) · **English**

### Why are my earlier conversations missing?

Diff Replay starts saving file versions when you enable capture. It can’t reconstruct old files from chat messages alone. Start a new agent, have it edit a file, then check **History**.

### A command ran. Why is the diff empty?

The diff shows what changed between the start and end of the turn. If a script changed a file and changed it back, there’s no final difference to show. Also check that the file is in the selected worktree and isn’t [excluded](storage.md).

### Why do several messages share a turn, or one turn appear twice?

Some terminals report when a task starts and ends but can’t distinguish individual prompts. Check the [backend guide](backends.md) for enhanced capture options. In Orca, you can also start and stop capture manually from **History**.

Before installing [Codex](codex.md) or [Antigravity](antigravity.md), Diff Replay checks for native plugins and managed hooks. It uses session, turn and tool call IDs to recognize duplicate events. Without IDs, it can be impossible to distinguish a full replay from a repeated task. Check **Settings** in Web, avoid combining a native plugin with manual hooks and reopen the session after changes.

### Can I undo just one change from a task that edited several files?

Yes. Open the turn or step diff and choose the files you need, or select just one hunk in a file. Review the preview before confirming.

### Why is the source unknown or in conflict?

Agents, scripts, editors and other processes can all change a file. Diff Replay can detect a change without knowing who made it. If several edits overlap, compare two checkpoints and keep the parts you need manually.

### Why can’t I apply a preview?

Generate a fresh preview if the previous one is more than 15 minutes old, has already been used, or the file has changed. If there’s a conflict, review the later edits in that file and resolve the conflict before trying again.

### What if a restore was interrupted?

Pause other writes to the project. Find the unfinished operation under **Actions** in Paseo or **Operations → Redo** in Web or Orca. Check the file path and preview before confirming recovery.

### Can Paseo and Orca share history?

Yes. Use the same machine, user account, worktree and history directory. Separate worktrees of the same repository have separate histories. If you move or rename the project directory, earlier history won’t automatically follow it.

### Can I use Diff Replay on Windows?

Native Windows isn’t supported. With WSL, follow the Linux instructions and run the agent, plugins and CLI in the same distribution. History is stored under the Linux user’s `~/.diffreplay` by default.

### Why didn’t the plugin version change after an update?

The update command in 1.0.3 only upgrades the CLI. After upgrading, run `diffreplay update --check` to see plugin versions, then `diffreplay update` to update the plugins the CLI manages. Update the Paseo and Orca plugins in their respective marketplaces. If Web still shows the old version, restart it. See [Update or uninstall](cli.md#update-or-uninstall).

[Installation](../../README.en.md) · [Review and recovery](review.md) · [Storage and privacy](storage.md)
