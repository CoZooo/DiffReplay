# Capture changes in Codex

[简体中文](../codex.md) · **English**

The native Codex plugin records turns and tool calls during a task. Review or restore edits using [Diff Replay Web or CLI](cli.md), [Paseo](paseo.md) or [Orca](orca.md) on the same machine, under the same user account and in the same worktree. The native plugin does not install the review interface.

## Choose one installation method

You’ll need a Codex CLI with `codex plugin` support, Node.js 20+, Python 3.10+ and Git. Use the same account and profile as the running agent. If you set `CODEX_HOME`, keep it consistent when installing and using Codex.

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
3. Run `diffreplay history --backend codex` in that worktree or choose **View history** in the Web overview. Open a turn to see its file diff and any available steps.

## If you already use hooks

- If you enabled Codex hooks in Paseo or Orca, run `diffreplay install codex` as usual. Installing or uninstalling the Codex plugin leaves those hooks in place.
- If you previously installed hooks through the Diff Replay CLI, run `diffreplay migrate codex` or choose **Switch to native plugin** in Web. Review trust in `/hooks`, then run the migration again.
- If a manual configuration conflicts, a plugin name is ambiguous or the status is uncertain, check the active profile and plugin list. Diff Replay won’t overwrite manual hooks or approve commands for you.
- Sessions launched by Paseo or Orca follow that host’s capture settings. If each turn is already recorded, leave enhanced hooks off. Codex hooks installed by a host take effect after you delegate capture in that host.

## Disable or remove

Enable or disable the native plugin in Codex’s plugin settings. For verified installations from Diff Replay or the GitHub marketplace above, use **Settings → Uninstall plugin** in Web or run `diffreplay uninstall codex`. Manage other installations in Codex, for example with `codex plugin remove diffreplay@cozooo`. Restart Codex afterward. Saved history remains available.

[Storage and privacy](storage.md) · [Review and recovery](review.md) · [FAQ](faq.md)
