# Capture changes in Antigravity

[简体中文](../antigravity.md) · **English**

The native Antigravity plugin records edits. Its bundled MCP server and skill let you ask the agent about recorded changes without installing the CLI or registering another server. For a visual review, open the same worktree in [Diff Replay Web](cli.md), [Paseo](paseo.md) or [Orca](orca.md).

## Choose one installation method

On the agent host, you need an Antigravity CLI with `agy plugin` support, Node.js 20+, Python 3.10+ and Git. If you use a custom configuration directory, install, manage and run the agent with the same account and profile.

| Where | Action |
| --- | --- |
| Diff Replay Web | **Settings → Antigravity → Install plugin** |
| Diff Replay CLI | `diffreplay install antigravity` |
| Directly with agy | `agy plugin install https://github.com/CoZooo/DiffReplay` |
| ZIP | Extract `diffreplay-antigravity.zip`, then run `agy plugin install "/path/to/antigravity"`. |

If Diff Replay is already listed, check whether it’s enabled before trying another method.

## Review and manage

Restart agy from the project directory and run a task that edits a file. Ask “Use Diff Replay to preview the files changed in the last turn.” You can also select the skill with `/diffreplay`. If history is empty, check the `diffreplay_history` connection in `/mcp` and verify that you started agy in the directory used for capture. While a background task is running, recent messages may appear together as one turn.

The server is read-only by default. To preview an undo, restore or redo, run `DIFFREPLAY_MCP_WRITE=1 agy` in the project directory. Try “Preview undoing the implementation and test changes from the last turn. Keep the logging I added later.” Review the proposed diff before deciding whether to apply it. See [MCP and the skill](mcp.md).

In Web, choose **Settings → Antigravity** to check the plugin’s version and status. Enable, disable or uninstall recognized plugins there or use either CLI:

| Action | Diff Replay CLI | Antigravity CLI |
| --- | --- | --- |
| Check | `diffreplay status antigravity` | `agy plugin list` |
| Enable | `diffreplay enable antigravity` | `agy plugin enable diffreplay` |
| Disable | `diffreplay disable antigravity` | `agy plugin disable diffreplay` |
| Uninstall | `diffreplay uninstall antigravity` | `agy plugin uninstall diffreplay` |

Restart agy after making changes. Select **Check again** in Web to refresh the status. Uninstalling the plugin keeps saved history.

## Update the plugin

Run `diffreplay update` to update plugins installed through Diff Replay CLI or Web. To check the version first, run `diffreplay update antigravity --check`. Updates preserve your settings and history. Disabled plugins stay disabled.

If you’re using CLI 1.0.1 through 1.0.3, first run `diffreplay update` to upgrade the CLI. Plugins installed by those versions need one separate update: run `diffreplay update antigravity` or restart Web and update Antigravity individually. Restart agy and check the version with `agy plugin list`.

For GitHub or ZIP installs, repeat the original installation with the new version. You don’t need to uninstall first. Back up any edits to the plugin files before reinstalling. Diff Replay won’t overwrite those files automatically.

## Switch from managed hooks

If you previously configured standalone hooks through Diff Replay CLI, use `diffreplay migrate antigravity` or **Switch to native plugin** in Web. Diff Replay removes the standalone hooks only after verifying that the native plugin is enabled. If Orca also uses those hooks, first disable enhanced capture under **Settings → Backends** in Orca. Manual entries and configurations with an uncertain source are preserved.

## Use with host plugins

- **Paseo:** Capture is automatic. Select **Review diff** on a conversation card. No separate plugin is needed for that session.
- **Orca terminal:** Capture is available by default. If you already enabled the native plugin, check its status under **Settings → Backends**.
- **Orca native chat:** If the agent uses its default profile and no native plugin is installed, choose **Settings → Backends → Antigravity → Enable enhanced capture**. This updates `~/.gemini/config/hooks.json` and also records external agy sessions sharing that configuration. Separate profiles do not inherit it. If individual turns are missing, use the Orca terminal or compare checkpoints taken before and after the task.

[Storage and privacy](storage.md) · [Review and recovery](review.md) · [FAQ](faq.md)
