# Diff Replay for Paseo

[简体中文](../paseo.md) · **English**

Choose **Diff Replay** in the left sidebar to open the project overview. Select an accessible worktree on this host to inspect its history, latest turn or workspace diff. Only pages opened this way show **Back to overview**. Workspace panels and conversation cards open the current project directly. Clear the agent filter to see standalone CLI sessions.

On a conversation card, select **Review diff** to see which files changed or **View steps** to see what the agent did. History starts when you enable capture. Earlier conversations won’t be imported.

## Mode and language

The panel opens in **Turn** mode. Switch to **Step** to inspect activity in the current scope. Switch back to **Turn** to resume your review. Use the **English / 中文** button at the top of the panel to switch languages.

## Install

Install Diff Replay on the machine running the Paseo service. You’ll need Paseo 0.22.4 or later, Git and Python 3.10 or later. Turn on plugins in **Settings → Plugins**, then choose one installation method.

**From the plugin directory:** In **Settings → Plugins**, search for **Diff Replay** and install `cozooo/diffreplay`. Make sure npm is available on the host. To install the same reviewed version from a terminal, run:

```sh
paseo plugin install cozooo/diffreplay
```

Use the directory or run `paseo plugin update diffreplay` to review and apply approved updates.

**From a release:** Extract `diffreplay-paseo.zip`. In the directory containing the extracted `paseo` folder, run:

```sh
paseo plugin install "$PWD/paseo"
```

**From source:** Run these commands from the repository root:

```sh
npm run build
paseo plugin install "$PWD/plugins/paseo"
```

For ZIP and source installs, keep the installed folder in place. Run `paseo plugin ls diffreplay` and check for `running`. Start a new agent, ask it to make a small edit and select **Review diff** in the conversation.

## Review changes

The **Record turns only** switch at the top of the panel is independent of the view mode. You can also change it in **Change tracking**. Turn it on to stop collecting new steps without losing existing ones. Switching it off resumes Step capture with the next turn.

For just the current workspace, open **Diff Replay** from the Command Center or a workspace tab.

- **One turn:** Open the conversation card to compare files before and after the turn. Select a file to switch between **Unified** and **Split**, expand unchanged lines or read either version in full.
- **History:** Open **Turn history** from an agent to see its records. Choose **Session diff** for cumulative changes. Expand **Details** to review the session through that turn, the agent’s changes or the file states before and after the turn.
- **Workspace:** Review staged, unstaged and untracked changes. If a file appears twice, check the label before choosing a version. Open **File history** to trace changes to that path.
- **Checkpoints:** Choose **Save checkpoint** to record the current state. Select **Set A** and **Set B** on two checkpoints, then **Compare A → B**. You can also choose comparison points from a turn’s **Details**.

## Inspect execution steps

Select **View steps** on a conversation card or a turn in **History**. Choose a marker on the timeline or an entry in the list to inspect its command, arguments, status, duration and artifacts. Use **Search steps** to find a command or **Failures** to isolate errors. **Raw** and **Rendered** show the same saved output in different formats.

Choose **Before step** or **After step** to browse a saved version. When both snapshots exist, select **Step diff** to compare files or **Preview step undo** to remove only that call’s changes. If a snapshot is missing, use **Turn diff** for the wider view. See [Step review and privacy](steps.md).

## Undo and restore

To roll back a single file across multiple edits, open **File history**, find a turn, select a layer and choose **Restore before turn** or **Restore after turn**. You can preview an earlier version immediately after applying. For an entire workspace, clear the file filter and open the turn’s **Details**. See [File recovery](review.md).

**Undo** a turn, file change or hunk to remove its changes while preserving unrelated later edits where possible. **Restore** a checkpoint to return the selected files to their saved state. Restoring can overwrite later manual work.

Check the preview before applying. Resolve conflicts manually or skip the affected files and preview again. Diff Replay lists paths that will change in the staging area and asks for a second confirmation before deleting untracked files. To redo a change, open **Actions**, select the operation and preview it.

## Optional capture settings

Open **Settings → Plugins → Diff Replay → Change tracking**. Start a new agent after making changes.

- **Antigravity:** **Save a baseline before sending** is on by default. You usually don’t need another plugin. See [Antigravity](antigravity.md).
- **Claude Code, Gemini CLI, Qwen Code and [Codex](codex.md):** For enhanced capture managed by Paseo, select **Install hooks** under **CLI tracking**. This updates the tool’s user configuration. If you have the native plugin, don’t add another set of hooks. For Codex hooks installed through Paseo, review trust in `/hooks`, then return to Diff Replay and select **Trusted, enable**.
- **Other backends:** Add a backend to **Delegated backend IDs** only after its [separate tracker](backends.md) is installed and working. Paseo stops recording that backend itself.

## Troubleshooting and removal

**Missing history:** Check the selected host and worktree, then clear the history filters. If the agent works in a nested repository, open the conversation or its **Turn history**. For errors, run `paseo plugin logs diffreplay`.

**Incomplete turns or unknown sources:** Some agents combine prompts, and overlapping edits can be hard to attribute. Save checkpoints before and after the task, compare them and check uncertain changes before reverting.

**Disable or uninstall:** If you want to remove CLI hooks, first select **Disable hooks** in **Change tracking**. Run `paseo plugin disable diffreplay` to disable the plugin or `paseo plugin remove diffreplay` to uninstall it. [Saved history](storage.md) stays on disk.

[Home](../../README.en.md)
