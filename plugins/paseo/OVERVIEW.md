Diff Replay shows which files changed during an agent turn. Open **Review diff** in a conversation to compare the saved versions, or **View steps** to see which tool ran, how long it took and what it returned.

The panel compares snapshots of the working tree and Git staging area. This includes new, non-ignored files and changes left by scripts or shell commands. Later edits and commits don’t rewrite saved comparisons. In **File history**, choose the version before or after any recorded turn to restore one file across multiple edits.

## Requirements

Use Paseo 0.22.4 or later with a local workspace on macOS or Linux. Git and Python 3.10 or later must be available on the daemon host. No Diff Replay account or token is required. Enhanced CLI capture needs Node.js 20 or later.

## Review and recovery

- Choose **Diff Replay** in the left sidebar to search accessible workspaces on this host. Select a worktree to see its history, latest turn or workspace diff. Use **Back to overview** to choose another project.
- Compare checkpoints or review a session, a turn or a single change. Switch between unified and side-by-side views.
- Preview an undo to remove selected changes while keeping unrelated edits. Restoring a checkpoint can replace later work. Check the preview before confirming. Changes to the Git index and deletion of untracked files require additional confirmation.
- History begins when capture starts. A backend may report a step without both file snapshots. In that case, review the enclosing turn. Overlapping edits can have uncertain authorship.

## Data and permissions

Diff Replay runs Git and a bundled Python program on the daemon host. It reads workspace files, the index and agent events. By default it saves recoverable file contents, prompts, public replies and available tool arguments and results in `~/.diffreplay`, without separate encryption. Connected Paseo clients with access can view this history. Diff Replay has no analytics or independent upload service. Uninstalling it leaves history on disk.

Your agent still communicates with its configured provider. Enable **Record turns only** to stop saving new steps across projects sharing that history directory. File snapshots continue. Configure sensitive path exclusions in `~/.diffreplay/config.json` before capture. Filtering cannot catch every secret.

For supported Antigravity launches, Diff Replay writes its bundled helper to `~/.diffreplay/companions` and forwards the local ACP session through it by default. Disable this in **Change tracking**. Optional CLI hooks for Claude Code, Codex, Gemini CLI and Qwen Code back up and update the selected CLI’s user configuration. Disable hooks before removing the plugin. No software is downloaded for these integrations.
