# Diff Replay

[简体中文](README.md) · **English**

Review, compare and undo agent edits by turn or step in a local browser, the terminal, Paseo or Orca.

Suppose an agent refactors a function in one turn and adds logging in the next. Open the first turn and you’ll still see the original refactor. To undo just part of it, select a hunk and preview its effect on your current code before applying it.

## Start in the terminal

On macOS or Linux with Git, Python 3.10+, Node.js 20+ and npm, run these commands in a project:

```sh
npm i -g diffreplay-cli
diffreplay
```

To try the Web UI without a global install, run `npx diffreplay-cli`.

Your browser opens the local overview. Select **View history** for a project’s recorded turns or **Workspace diff** for its current changes. Use `diffreplay diff` directly in your terminal. Neither requires Paseo or Orca.

![Diff Replay Web project overview](assets/web.png)

To record standalone sessions, choose [Codex](docs/en/codex.md) or [Antigravity](docs/en/antigravity.md) under **Settings** in Web and select **Install plugin**. Alternatively, run `diffreplay install codex` or `diffreplay install antigravity`. Review trust in Codex’s `/hooks`. If you already use managed hooks, follow the migration prompt. See the [CLI and Web guide](docs/en/cli.md).

## Choose a mode

- **Turn** (default): Compare files before and after one request, or review cumulative changes for a session or agent.
- **[Step](docs/en/steps.md):** Follow a turn’s input, tool calls and public replies on a timeline. Select a step to inspect its command, arguments, result, duration and artifacts. With before and after snapshots, you can review or undo that step alone.

**Record turns only** is a separate switch. It stops saving new steps and intermediate snapshots while keeping earlier steps available. Switching views never changes this setting.

To roll back a file edited many times, open its [file history](docs/en/review.md), select the version before or after a turn and preview it. You can restore that version directly without undoing each intervening edit.

Use the language button at the top of the panel to switch between English and Simplified Chinese.

| Paseo · Inspect a tool call | Orca · Compare saved versions |
| --- | --- |
| ![Execution timeline and tool arguments in Paseo](plugins/paseo/assets/steps.png) | ![Side-by-side diff of a retry policy in Orca](plugins/orca/assets/review.png) |

## Use Diff Replay in Paseo and Orca

Diff Replay supports local workspaces on macOS and Linux. Install Git and Python 3.10 or later on the machine running your agent. Some enhanced capture options also require Node.js 20 or later.

**From the plugin directory:** In Paseo, go to **Settings → Plugins**, search for **Diff Replay** and install `cozooo/diffreplay`. The equivalent command is `paseo plugin install cozooo/diffreplay`. In Orca, search for **Diff Replay** and choose `cozooo.diffreplay`.

Diff Replay runs Git and Python on the host, reads the workspace, staging area and agent events, and writes files or index entries when you confirm a recovery. Saved history includes recoverable file contents in `~/.diffreplay` on the host without separate encryption. Review [privacy and exclusions](docs/en/storage.md) before recording.

To install from source, run `npm run build` with Node.js at the repository root. Then run the command for your platform:

| Platform | Install | Open Diff Replay |
| --- | --- | --- |
| [Paseo 0.22.4 or later](docs/en/paseo.md) | `paseo plugin install "$PWD/plugins/paseo"` | Choose **Diff Replay** in the left sidebar or **Review diff** in a conversation. |
| [Orca 1.4.295 or later](docs/en/orca.md) | `orca plugin install "$PWD/plugins/orca" --json` | Open **Diff Replay** in the right sidebar. |

If you have a release ZIP, skip the build. Extract the archive and substitute the path to the extracted plugin folder in the installation command. Follow the platform’s prompts to enable plugins and confirm permissions, then start a new agent.

Open **Diff Replay** in Paseo’s left sidebar or choose **Overview** in Orca. Pick a project and worktree to open its history or workspace diff. Plugins show workspaces accessible on that host. For a local folder outside these apps, use `diffreplay add DIR` to include it in Web.

## Review your first turn

1. Ask the agent to edit a file. When it finishes, open **History** and select the latest turn.
2. Choose a file and switch between unified and side-by-side views. Expand unchanged lines for context or read the full file before and after the edit.
3. To find which call made an edit, select **View steps** and choose a tool from the timeline or list.
4. Select a hunk, file, step or entire turn to undo. Check the preview and apply it only if the result looks right.

**Undoing a turn** tries to preserve unrelated edits made afterward. **Restoring a checkpoint** returns the selected files to their saved state and can overwrite later changes. You can preview and redo either operation. See [Review and recovery](docs/en/review.md).

## What gets recorded

- Each turn starts from the file state at the beginning of that turn. Diff Replay can capture changes to files and the Git staging area made through editing tools, shell commands, scripts and Git operations.
- History starts when you enable capture. You don’t need to commit. Later edits, commits and branch switches won’t change saved diffs.
- Step details depend on the backend. If several agents work at once and Diff Replay can’t tell who made an edit, it marks the source as unknown or conflicting.
- By default, Diff Replay saves available step content, including commands, arguments and output. See [Step content and privacy](docs/en/steps.md#step-content-and-privacy) to turn this off.

## Agent support

Diff Replay uses the platform’s default capture method. Whether it can distinguish individual prompts depends on the platform and agent. Find your setup in the [compatibility table](docs/en/backends.md).

Paseo records its built-in [Antigravity](docs/en/antigravity.md) and [Codex](docs/en/codex.md) sessions by default. For standalone terminals, install the native plugin for each agent you use. Use one capture method per session.

[Storage and privacy](docs/en/storage.md) · [Large and binary files](docs/en/large.md) · [FAQ](docs/en/faq.md)

## License

Diff Replay is licensed under [Apache-2.0](LICENSE). See the [copyright notice](NOTICE) and [upstream licenses for the optional patches](patches/README.md).
