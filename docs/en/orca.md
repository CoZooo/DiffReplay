# Diff Replay for Orca

[简体中文](../orca.md) · **English**

Choose **Overview** to browse local projects and worktrees on this host. Select **View history**, **Latest turn** or a specific turn in **Recent activity**.

Open **Diff Replay** in the right sidebar and choose a local worktree. By default, Diff Replay records terminal tasks that Orca can identify. Native chat support varies by backend.

## Mode and language

The panel opens in **Turn** mode. Switch to **Step** to browse activity by turn in the selected worktree. Use the **English / 中文** button at the top of the panel to switch languages.

## Install

You’ll need Orca 1.4.295 or later, Git and Python 3.10 or later. Turn on plugins in **Settings → Plugins**, then choose one installation method. On Linux, use `orca-ide` in place of `orca` if that’s the name of your Orca CLI.

**From the plugin directory:** Search for Diff Replay and verify the repository owner. Orca shows **Full access** because the plugin runs Git and Python on the host to save history and apply the recovery operations you confirm. Its installed ID is `owner.diffreplay`, with the repository owner in lowercase.

Update marketplace installations in Orca’s plugin directory. The `diffreplay update` command doesn’t update the Orca plugin.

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

## Ask an agent about project history

Install Node.js 20 or later on the agent host. After enabling the plugin, find `diffreplay` under **Settings → MCP servers → From plugins** in Orca. Check which agents and workspaces can use it. Leave **Share one process across agents** off so each session starts the server in its own project directory.

Start a new local session with an agent that accepts Orca’s MCP servers, such as Codex, Claude Code or OpenCode. Try asking: “Use Diff Replay to find the last two steps that changed the retry count and show me the original edits.” You don’t need the Diff Replay CLI. Clients that support MCP prompts can read the bundled skill through the `diffreplay` prompt. Orca doesn’t install it separately in the agent’s skills list.

The server is read-only by default. For undo, restore or redo, pass `DIFFREPLAY_MCP_WRITE=1` to the MCP server process and start a new session. If the agent filters out the variable or starts the server outside your project, turn off the plugin’s server for that agent in Orca and use a [project-specific MCP configuration](mcp.md). If a server with the same name is already configured, use just one.

## Review a task

Turn on **Record turns only** in **Settings** at the top right to pause step capture. Existing steps stay available. Switch it off to resume recording steps with the next turn.

1. Start a terminal agent in a local workspace and have it make a small change. Open **Diff Replay → History**, refresh and select **Turn** on that entry.
2. Choose **Session** for cumulative changes. The **…** menu offers **Session through this turn** and **View agent changes**. You can also filter by repository-relative file path.
   In **Search**, combine filename, time, command, result and status filters to find turns or steps across sessions.
3. In the turn diff, expand a file to switch between unified and side-by-side views, expand unchanged lines or read the full file. Choose **File actions → File history** to trace earlier changes.
4. In **Checkpoints**, select **Create** to save the current state. Choose a start and end point to compare versions, or select **View files** to browse the snapshot.

**No automatic history?** Open **History → Manual capture**, choose a terminal and select **Start capture** before the task. Select **End capture** when it finishes. This records the net change across the whole worktree, including edits from other terminals and people. Use only one capture method per task.

## Inspect execution steps

In **History**, open a turn’s **… → View steps** menu. Search commands, arguments or results, or filter by step type and status. Select a timeline marker or list entry to check its duration, exit code, result and artifacts. Switch between **Raw** and **Rendered** to change the presentation.

Choose **Before** or **After** to browse a saved version. When both snapshots exist, choose **View changes** to review individual files. If only the turn was captured, review the turn in **History**. Manual capture cannot reconstruct individual steps from the terminal. See [Step review and privacy](steps.md).

## Revert and restore

In **File history**, choose **Before turn** or **After turn** to inspect the saved file. To restore that version, choose **Preview file restore**. After applying, the next older version is selected if available. It is never applied automatically. See [File recovery](review.md).

- In a diff, choose **Select files**, check the files you need and choose **Preview changes** to see the original edits. To undo them, select **Preview undo** on that page, review the result and choose **Confirm undo**.
- For a single file or hunk, use **Preview file undo** or **Preview hunk undo** in the diff.
- In **Checkpoints**, choose **View files**, select files and choose **Preview files** to read their saved contents. To replace your current files, select **Preview restore** on that page, review the diff and choose **Confirm restore**.
- To adjust your file list, cancel the undo or restore preview and choose **Back to selection**. The files you checked stay selected.
- Check the path and contents in the preview. Resolve any conflicts and preview again. Deleting a file requires a second confirmation. To bring a reverted change back, open **Operations → Redo** and preview the operation.

Use **Operations → MCP log** to inspect searches, previews and writes requested through [MCP](mcp.md).

## Optional enhanced capture

Open **Diff Replay → Settings → Backends** and check which recorder is active. To configure hooks through Orca, select the tool and choose **Enable enhanced capture**. This updates the tool’s user configuration. Start a new agent afterward.

- **[Antigravity](antigravity.md):** If you have the native plugin, check whether it’s enabled. Otherwise, for native chats using the default profile, try enhanced capture. This also records sessions sharing that profile outside Orca.
- **Claude Code, Gemini CLI and Qwen Code:** The setting takes effect in new agents. For [Codex](codex.md) hooks installed through Orca, trust the commands in `/hooks` first and select **I trusted it in /hooks — enable capture**. Avoid adding manual hooks alongside the native plugin.
- **OpenCode and other external trackers:** [Install the tracker](backends.md) first. Switching the capture source doesn’t install it.

## Troubleshooting and removal

**Missing or combined turns:** Check your worktree, clear the filters and refresh. History starts when you enable capture. Some terminals and chats can’t distinguish prompts. Try enhanced capture or save checkpoints before and after the task. Only available local worktrees appear in the panel.

**Plugin won’t load:** Check that plugins are enabled, then run `orca plugin logs local.diffreplay --json`.

**Disable or uninstall:** First choose **Disable enhanced capture** under **Settings → Backends** for each tool you enabled. Run `orca plugin disable local.diffreplay --json` to disable the plugin or `orca plugin uninstall local.diffreplay --json` to uninstall it. [Saved history](storage.md) stays on disk.

[Home](../../README.en.md)
