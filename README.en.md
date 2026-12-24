# DiffReplay

[简体中文](README.md) · **English**

Review, compare and undo an agent’s file changes one conversation turn at a time in Paseo and Orca.

Suppose an agent refactors a function in one turn and adds logging in the next. Open the first turn and you’ll still see the original refactor. To undo just part of it, select a hunk and preview its effect on your current code before applying it.

## Choose a mode

The panel opens in **Turn** mode, where you can review files, browse history, compare checkpoints and undo changes. **Step** is a placeholder. It doesn’t record or display individual steps yet. Switch back to **Turn** to continue reviewing.

Use the language button at the top of the panel to switch between English and Simplified Chinese.

## Install

DiffReplay supports local workspaces on macOS and Linux. Install Git and Python 3.10 or later on the machine running your agent. Some enhanced capture options also require Node.js 20 or later.

To install from source, run `npm run build` with Node.js at the repository root. Then run the command for your platform:

| Platform | Install | Open DiffReplay |
| --- | --- | --- |
| [Paseo 0.22.4 or later](docs/en/paseo.md) | `paseo plugin install "$PWD/plugins/paseo"` | Select **Review diff** in a conversation or search for DiffReplay in the Command Center. |
| [Orca 1.4.295 or later](docs/en/orca.md) | `orca plugin install "$PWD/plugins/orca" --json` | Open **DiffReplay** in the right sidebar. |

If you have a release ZIP, skip the build. Extract the archive and substitute the path to the extracted plugin folder in the installation command. Follow the platform’s prompts to enable plugins and confirm permissions, then start a new agent.

## Review your first turn

1. Ask the agent to edit a file. When it finishes, open **History** and select the latest turn.
2. Choose a file and switch between unified and side-by-side views. Expand unchanged lines for context or read the full file before and after the edit.
3. Select a hunk, file or entire turn to undo. Check the preview and apply it only if the result looks right.

**Undoing a turn** tries to preserve unrelated edits made afterward. **Restoring a checkpoint** returns the selected files to their saved state and can overwrite later changes. You can preview and redo either operation. See [Review and recovery](docs/en/review.md).

## What gets recorded

- Each turn starts from the file state at the beginning of that turn. DiffReplay can capture changes to files and the Git staging area made through editing tools, shell commands, scripts and Git operations.
- History starts when you enable capture. You don’t need to commit. Later edits, commits and branch switches won’t change saved diffs.
- Each turn shows the net change. If several agents work at once and DiffReplay can’t tell who made an edit, it marks the source as unknown or conflicting.

## Agent support

DiffReplay uses the platform’s default capture method. Whether it can distinguish individual prompts depends on the platform and agent. Find your setup in the [compatibility table](docs/en/backends.md).

Paseo records [Antigravity](docs/en/antigravity.md) automatically. In Orca, open **Backends**, select **Antigravity** and choose **Enable enhanced capture**. Use only one capture method per session.

[Storage and privacy](docs/en/storage.md) · [Large and binary files](docs/en/large.md) · [FAQ](docs/en/faq.md)
