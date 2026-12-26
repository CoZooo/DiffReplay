# Capture changes in Codex

[简体中文](../codex.md) · **English**

The native Codex plugin records turns and tool calls. Its bundled MCP server and skill let you ask Codex about recorded changes without installing the CLI or registering another server. For a visual review, open the same worktree in [Diff Replay Web](cli.md), [Paseo](paseo.md) or [Orca](orca.md).

## Choose one installation method

You’ll need a Codex CLI with `codex plugin` support, Node.js 20+, Python 3.10+ and Git. Use the same account and profile as the running agent. If you set `CODEX_HOME`, use the same absolute path when installing and running Codex.

**With Diff Replay:** Open **Settings** in Web, select **Codex** and choose **Install plugin**, or run:

```sh
diffreplay install codex
```

**From GitHub using Codex:**

```sh
codex plugin marketplace add CoZooo/DiffReplay
codex plugin add diffreplay@cozooo
```

**From a ZIP:** Extract `diffreplay-codex.zip` and keep the entire `codex` folder, including hidden directories. Replace the path below with that folder, not its `plugins/codex` subdirectory:

```sh
codex plugin marketplace add "/path/to/codex"
codex plugin add diffreplay@cozooo
```

If you already have a marketplace with this name, run `codex plugin marketplace list` to check its source. Avoid registering both the local and GitHub marketplaces under the same profile.

## Review trust and verify capture

1. Open `/hooks` in a Codex session. Review and trust the Diff Replay hooks. Installing or enabling a plugin does not grant trust, and changed commands may need another review.
2. Restart Codex and make a small edit in the project. Check the plugin with `codex plugin list` or, if you have the Diff Replay CLI, run `diffreplay status codex`.
3. In a new session, ask “Use Diff Replay to preview the changes from the last turn.” You can also select `diffreplay:diffreplay` from the skills list. If history is empty, check that the project directory and `DIFFREPLAY_HOME` match the ones used during capture.

## Preview an undo in Codex

The server is read-only by default. To preview an undo, restore or redo, start Codex in the project directory with write access for that session:

```sh
DIFFREPLAY_MCP_WRITE=1 codex
```

Try “Preview undoing the implementation and test changes from the last turn. Keep the logging I added later.” Review the proposed diff before deciding whether to apply it. Launch Codex without the flag next time to return to read-only access. See [MCP and the skill](mcp.md).

## If you already use hooks

- If you enabled Codex hooks in Paseo or Orca, run `diffreplay install codex` to share the plugin hooks between your terminal and those hosts. If `/hooks` still lists two sets of Diff Replay hooks, run `diffreplay update codex` or check for updates in Web and choose **Combine duplicate hooks**.
- If you previously installed hooks through the Diff Replay CLI, run `diffreplay migrate codex` or choose **Switch to native plugin** in Web. Review trust in `/hooks`, then run the migration again.
- If a manual configuration conflicts, a plugin name is ambiguous or the status is uncertain, check the active profile and plugin list. Diff Replay won’t overwrite manual hooks or approve commands for you.
- Sessions launched by Paseo or Orca use the host’s capture settings. The host can still record while the plugin awaits approval in `/hooks`. Removing the plugin with `diffreplay uninstall codex` restores hooks only for hosts that still use them.

## Update

Run `diffreplay update codex --check` to check versions, duplicate hooks and trust without changing configuration. Use `diffreplay update codex` to update an enabled local plugin installed by Diff Replay. Verified duplicate hooks are merged even when no newer version is available. Disabled plugins stay disabled. Restart Codex and review any changed commands in `/hooks`.

For an installation from the GitHub marketplace, use Codex to refresh the marketplace and install the new version:

```sh
codex plugin marketplace upgrade cozooo
codex plugin add diffreplay@cozooo
```

For a ZIP installation, replace the plugin files in the registered directory with the new release, then run the second command. The `codex plugin add` command enables the plugin.

## Disable or remove

Enable or disable the native plugin in Codex’s plugin settings. For verified installations from Diff Replay or the GitHub marketplace above, use **Settings → Uninstall plugin** in Web or run `diffreplay uninstall codex`. Manage other installations in Codex, for example with `codex plugin remove diffreplay@cozooo`. Restart Codex afterward. Saved history remains available.

[Storage and privacy](storage.md) · [Review and recovery](review.md) · [FAQ](faq.md)
