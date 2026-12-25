# Capture changes in Antigravity

[简体中文](../antigravity.md) · **English**

The native plugin appears in `agy plugin list` whether installed through Diff Replay CLI, Web or `agy`. Review history and restore files with [Web or CLI](cli.md), [Paseo](paseo.md) or [Orca](orca.md). The plugin captures changes but does not install the review interface.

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

Restart agy and run a task that changes a file. In the same worktree, run `diffreplay` and choose **View history**, or run `diffreplay history --backend antigravity`. While a background task is still running, recent messages may appear together as one turn.

In Web, choose **Settings → Antigravity** to check the plugin’s version and status. Enable, disable or uninstall recognized plugins there or use either CLI:

| Action | Diff Replay CLI | Antigravity CLI |
| --- | --- | --- |
| Check | `diffreplay status antigravity` | `agy plugin list` |
| Enable | `diffreplay enable antigravity` | `agy plugin enable diffreplay` |
| Disable | `diffreplay disable antigravity` | `agy plugin disable diffreplay` |
| Uninstall | `diffreplay uninstall antigravity` | `agy plugin uninstall diffreplay` |

Restart agy after making changes. Select **Check again** in Web to refresh the status. Uninstalling the plugin keeps saved history.

## Switch from managed hooks

If you previously configured standalone hooks through Diff Replay CLI, use `diffreplay migrate antigravity` or **Switch to native plugin** in Web. Diff Replay removes the standalone hooks only after verifying that the native plugin is enabled. If Orca also uses those hooks, first disable enhanced capture in Orca’s **Backends** tab. Manual entries and configurations with an uncertain source are preserved.

## Use with host plugins

- **Paseo:** Capture is automatic. Select **Review diff** on a conversation card. No separate plugin is needed for that session.
- **Orca terminal:** Capture is available by default. If you already enabled the native plugin, check its status under **Backends**.
- **Orca native chat:** If the agent uses its default profile and no native plugin is installed, choose **Backends → Antigravity → Enable enhanced capture**. This updates `~/.gemini/config/hooks.json` and also records external agy sessions sharing that configuration. Separate profiles do not inherit it. If individual turns are missing, use the Orca terminal or compare checkpoints taken before and after the task.

[Storage and privacy](storage.md) · [Review and recovery](review.md) · [FAQ](faq.md)
