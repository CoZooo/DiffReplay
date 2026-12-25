# Frequently asked questions

[简体中文](../faq.md) · **English**

### Why are my earlier conversations missing?

Diff Replay starts saving file versions when you enable capture. It can’t reconstruct old files from chat messages alone. Start a new agent, have it edit a file, then check **History**.

### A command ran. Why is the diff empty?

The diff shows what changed between the start and end of the turn. If a script changed a file and changed it back, there’s no final difference to show. Also check that the file is in the selected worktree and isn’t [excluded](storage.md).

### Why do several messages share a turn, or one turn appear twice?

Some terminals report when a task starts and ends but can’t distinguish individual prompts. Check the [backend guide](backends.md) for enhanced capture options. In Orca, you can also start and stop capture manually from **History**.

Before installing [Codex](codex.md) or [Antigravity](antigravity.md), Diff Replay checks for native plugins and managed hooks. It uses session, turn and tool call IDs to recognize duplicate events. Without IDs, it can be impossible to distinguish a full replay from a repeated task. Check **Settings** in Web, avoid combining a native plugin with manual hooks and reopen the session after changes.

### Why does a file appear twice?

You may have both staged and unstaged changes. Check the label next to the file before choosing which version to change. Unstaging a file leaves your working copy intact.

### Why is the source unknown or in conflict?

Agents, scripts, editors and other processes can all change a file. Diff Replay can detect a change without knowing who made it. If several edits overlap, compare two checkpoints and keep the parts you need manually.

### Why can’t I apply a preview?

Generate a fresh preview if the previous one is more than 15 minutes old, has already been used, or the affected files have changed. Resolve Git merge conflicts in Git first. Special files, content conversion rules and submodules may require Git’s own tools.

### What if a restore was interrupted?

Pause other work that writes to the project. Find the unfinished operation under **Actions** in Paseo or **Redo** in Orca. Preview the reverse operation, check every affected path and recover the entire operation. Verify the result before continuing.

### Can Paseo and Orca share history?

Yes. Use the same machine, user account, worktree and history directory. Separate worktrees of the same repository have separate histories. If you move or rename the project directory, earlier history won’t automatically follow it.

[Installation](../../README.en.md) · [Review and recovery](review.md) · [Storage and privacy](storage.md)
