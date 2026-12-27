# Diff Replay for Paseo

[简体中文](../paseo.md) · **English**

Choose **Diff Replay** in the left sidebar to open the project overview. Select an accessible worktree on this host to inspect its history or latest turn. Only pages opened this way show **Back to overview**. Workspace panels and conversation cards open the current project directly. Clear the agent filter to see standalone CLI sessions.

When files change, select **Review diff** on the conversation card to see the edits or **View steps** to see what the agent did. Turns without file changes are still available in **History**. History starts when you enable capture. Earlier conversations won’t be imported.

If **Changes before interruption** appears after a follow-up message, the card shows edits from the previous turn. Those edits stay in place, and the agent can continue with the new message.

## Mode and language

The panel opens in **Turn** mode. Switch to **Step** to inspect activity in the current scope. Switch back to **Turn** to resume your review. Use the **English / 中文** button at the top of the panel to switch languages.

## Install

Install Diff Replay on the machine running the Paseo service. You’ll need Paseo 0.22.4 or later, Git and Python 3.10 or later. Turn on plugins in **Settings → Plugins**, then choose one installation method.

**From the plugin directory:** In **Settings → Plugins**, search for **Diff Replay** and install `cozooo/diffreplay`. Make sure npm is available on the host. To install the same reviewed version from a terminal, run:

```sh
paseo plugin install cozooo/diffreplay
```

Use the Paseo marketplace or run `paseo plugin update diffreplay` to review and apply approved updates. The `diffreplay update` command doesn’t update the Paseo plugin.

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

Turn on **Record turns only** in **Settings → Plugins → Diff Replay → Change tracking** to pause step capture. Previous steps stay available. Switch it off to resume recording steps with the next turn.

For just the current workspace, open **Diff Replay** from the Command Center or a workspace tab.

- **One turn:** Open the conversation card to compare files before and after the turn. Choose a filename to switch between **Unified** and **Split**, expand unchanged lines or read either version in full.
- **History:** Open **Turn history** from an agent to see its records. Choose **Session diff** for cumulative changes. Expand **Details** to review the session through that turn, the agent’s changes or the file states before and after the turn.
- **File history:** Open a file’s diff and choose **File history** to see which turns changed it.
- **Checkpoints:** Choose **Save checkpoint** to record the current state. Select **Set A** and **Set B** on two checkpoints, then **Compare A → B**. You can also choose comparison points from a turn’s **Details**.

## Inspect execution steps

Select **View steps** on a conversation card or a turn in **History**. Choose a marker on the timeline or an entry in the list to inspect its command, arguments, status, duration and artifacts. Use **Search steps** to find a command or **Failures** to isolate errors. **Raw** and **Rendered** show the same saved output in different formats.

Choose **Before step** or **After step** to browse a saved version. To undo an edit from that call, select **Step diff** and open the file. If a snapshot is missing, use **Turn diff** to review the turn. See [Step review and privacy](steps.md).

## Undo and restore

Open **File history**, find a turn and choose **Before turn** or **After turn** to inspect the saved file. To restore that version, choose **Preview file restore**. See [File recovery](review.md).

- In the diff, check the files whose edits you want to undo and choose **Preview undo**. Verify that unrelated edits are preserved before choosing **Confirm undo**.
- Choose a filename in a checkpoint to read its saved contents. To replace current files, check them and choose **Preview restore**. Review the diff before choosing **Confirm restore**.

Choose **Cancel** to return to the list with your selections and filters intact. Resolve any conflicts and preview again. Deleting a file requires a second confirmation. To redo a change, open **Actions**, select the operation and preview it.

## Optional capture settings

Open **Settings → Plugins → Diff Replay → Change tracking**. Start a new agent after making changes.

- **Antigravity:** **Save a snapshot before sending** is on by default. You usually don’t need another plugin. See [Antigravity](antigravity.md).
- **[Codex](codex.md):** Under **CLI tracking**, choose **Use Codex plugin** if the native plugin is installed, or **Install hooks** otherwise. Review trust in `/hooks` and follow the prompt to enable recording. Paseo records new sessions itself if the hooks are unavailable.
- **Claude Code, Gemini CLI and Qwen Code:** Select **Install hooks** under **CLI tracking** to add capture commands to the tool’s user configuration.
- **Other backends:** Add a backend to **Delegated backend IDs** only after its [separate tracker](backends.md) is installed and working. Paseo stops recording that backend itself.

## Troubleshooting and removal

**Missing history:** Check the selected host and worktree, then clear the history filters. If the agent works in a nested repository, open the conversation or its **Turn history**. For errors, run `paseo plugin logs diffreplay`.

**Incomplete turns or unknown sources:** Some agents combine prompts, and overlapping edits can be hard to attribute. Save checkpoints before and after the task, compare them and check uncertain changes before reverting.

**Disable or uninstall:** If you want to remove CLI hooks, first select **Disable hooks** in **Change tracking**. Run `paseo plugin disable diffreplay` to disable the plugin or `paseo plugin remove diffreplay` to uninstall it. [Saved history](storage.md) stays on disk.

## Ask an agent to review history or recover files

Install Node.js 20 or later on the host. Start or reopen an interactive agent that supports MCP and ask, “Which files changed the last time the retry tests passed?” The plugin provides the Diff Replay MCP server and skill for that session. No separate CLI installation is required. Whether the skill appears in a menu or as a slash command depends on the provider.

Access is read-only by default and limited to the current project. To restore files, open **Settings → Plugins → Diff Replay → Change tracking → MCP and Skill**, enable **Allow agents to undo changes and restore files**, then reopen the agent. Keep tool approvals enabled. Try “Undo only the retry logic and tests. Keep the logging I added and show me the diff first.” See [MCP and Skill](mcp.md).

If another plugin or a manual configuration already provides the service, turn off **Allow agents to search project history** and reopen the agent. This only disables the server supplied by the Paseo plugin. File tracking continues.

[Home](../../README.en.md)
