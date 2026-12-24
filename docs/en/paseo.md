# DiffReplay for Paseo

[简体中文](../paseo.md) · **English**

Select **Review diff** on a conversation card to see the files changed in that turn. History starts when you enable capture. Earlier conversations won’t be imported.

## Mode and language

The panel opens in **Turn** mode for history, checkpoint comparisons and undo. **Step** is a placeholder and doesn’t yet record or display individual steps. Select **Back to Turn** to continue reviewing. Use the **English / 中文** button at the top of the panel to switch languages.

## Install

Install DiffReplay on the machine running the Paseo service. You’ll need Paseo 0.22.4 or later, Git and Python 3.10 or later. Turn on plugins in **Settings → Plugins**, then choose one installation method.

**From a release:** Extract `diffreplay-paseo.zip`. In the directory containing the extracted `paseo` folder, run:

```sh
paseo plugin install "$PWD/paseo"
```

**From source:** Run these commands from the repository root:

```sh
npm run build
paseo plugin install "$PWD/plugins/paseo"
```

Keep the installed folder in place. Run `paseo plugin ls diffreplay` and check for `running`. Start a new agent, ask it to make a small edit and select **Review diff** in the conversation.

## Review changes

Open **DiffReplay** from the Command Center or a workspace tab.

- **One turn:** Open the conversation card to compare files before and after the turn. Select a file to switch between **Unified** and **Split**, expand unchanged lines or read either version in full.
- **History:** Open **Turn history** from an agent to see its records. Choose **Session diff** for cumulative changes. Expand **Details** to review the session through that turn, the agent’s changes or the file states before and after the turn.
- **Workspace:** Review staged, unstaged and untracked changes. If a file appears twice, check the label before choosing a version. Open **File history** to trace changes to that path.
- **Checkpoints:** Choose **Save checkpoint** to record the current state. Select **Set A** and **Set B** on two checkpoints, then **Compare A → B**. You can also choose comparison points from a turn’s **Details**.

## Undo and restore

**Undo** a turn, file change or hunk to remove its changes while preserving unrelated later edits where possible. **Restore** a checkpoint to return the selected files to their saved state. Restoring can overwrite later manual work.

Check the preview before applying. Resolve conflicts manually or skip the affected files and preview again. DiffReplay lists paths that will change in the staging area and asks for a second confirmation before deleting untracked files. To redo a change, open **Actions**, select the operation and preview it.

## Optional capture settings

Open **Settings → Plugins → DiffReplay → Change tracking**. Start a new agent after making changes.

- **Antigravity:** **Save a baseline before sending** is on by default. You usually don’t need another plugin. See [Antigravity](antigravity.md).
- **Claude Code, Gemini CLI, Qwen Code and Codex:** Select **Install hooks** under **CLI tracking**. This updates the tool’s user configuration. For Codex, review and trust the commands in `/hooks`, then return to DiffReplay and select **Trusted, enable**.
- **Other backends:** Add a backend to **Delegated backend IDs** only after its [separate tracker](backends.md) is installed and working. Paseo stops recording that backend itself.

## Troubleshooting and removal

**Missing history:** Check the selected host and worktree, then clear the history filters. If the agent works in a nested repository, open the conversation or its **Turn history**. For errors, run `paseo plugin logs diffreplay`.

**Incomplete turns or unknown sources:** Some agents combine prompts, and overlapping edits can be hard to attribute. Save checkpoints before and after the task, compare them and check uncertain changes before reverting.

**Disable or uninstall:** If you want to remove CLI hooks, first select **Disable hooks** in **Change tracking**. Run `paseo plugin disable diffreplay` to disable the plugin or `paseo plugin remove diffreplay` to uninstall it. [Saved history](storage.md) stays on disk.

[Home](../../README.en.md)
