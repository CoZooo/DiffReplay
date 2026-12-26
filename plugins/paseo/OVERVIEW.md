Diff Replay shows which files changed during an agent turn. Open **Review diff** in a conversation to compare the saved versions, or **View steps** to see which tool ran, how long it took and what it returned.

Each turn compares files as they were when the agent started and finished. This includes new, non-ignored files and changes made by scripts or shell commands. Later edits and commits don’t rewrite saved comparisons. In **File history**, choose the version before or after any recorded turn to restore one file across multiple edits.

## Requirements

Use Paseo 0.22.4 or later with a local workspace on macOS or Linux. Git and Python 3.10 or later must be available on the daemon host. No Diff Replay account or token is required. Enhanced CLI capture needs Node.js 20 or later.

## Review and recovery

- Choose **Diff Replay** in the left sidebar and open a project’s history or latest turn. Use **Back to overview** to choose another project.
- Compare checkpoints or review changes by agent, session, turn or step. Switch between unified and side-by-side views.
- Select files and choose **Preview changes** to see the original edits. To undo them, select **Preview undo** on that page, review the result and choose **Confirm undo**.
- In a checkpoint, choose **Preview files** to read the saved versions. To replace your current files, select **Preview restore** on that page, review the result and choose **Confirm restore**. Deletions require a second confirmation.
- History begins when capture starts. A backend may report a step without both file snapshots. In that case, review the enclosing turn. Overlapping edits can have uncertain authorship.

## Data and permissions

Diff Replay runs Git and a bundled Python program on the daemon host. It reads workspace files and agent events. By default it saves recoverable file contents, prompts, public replies and available tool arguments and results in `~/.diffreplay`, without separate encryption. Connected Paseo clients with access can view this history. Diff Replay has no analytics or independent upload service. Uninstalling it leaves history on disk.

Your agent still communicates with its configured provider. Enable **Record turns only** to stop saving new steps across projects sharing that history directory. File snapshots continue. Configure sensitive path exclusions in `~/.diffreplay/config.json` before capture. Filtering cannot catch every secret.

For supported Antigravity sessions, Diff Replay uses a local helper to save a snapshot before sending each message. To turn this off, disable **Save a snapshot before sending** in **Change tracking**. Optional hooks for Claude Code, Codex, Gemini CLI and Qwen Code back up and update the selected CLI’s user configuration. Disable hooks before removing the plugin.
