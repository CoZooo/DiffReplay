# Capture changes from command-line agents

[简体中文](../hooks.md) · **English**

For standalone [Codex](codex.md) or [Antigravity](antigravity.md), install the native plugin with [Web or CLI](cli.md). No separate Hooks ZIP is needed. To switch from previous CLI-managed hooks, use `diffreplay migrate codex` or `diffreplay migrate antigravity`.

If you work in [Paseo](paseo.md) or [Orca](orca.md), install the corresponding host plugin and start a new agent. If history already shows a separate entry for each turn, no extra setup is needed.

If multiple prompts appear together or the first edit is missing, try command hooks. They let the agent tell Diff Replay when to start and stop recording. **Use one capture method per session** to avoid duplicate turns.

## Enable hooks in Diff Replay

| Where you work | What to do |
| --- | --- |
| Claude Code, Gemini CLI, Qwen Code or Codex in Paseo | Open **Settings → Plugins → Diff Replay → Change tracking**. Under **CLI tracking**, find your backend and choose **Install hooks**. |
| The same tools in Orca | Open **Diff Replay → Settings → Backends** in the right sidebar, select the backend and choose **Enable enhanced capture**. |
| Antigravity | Paseo records by default, as does the Orca terminal. For native chats using the default configuration, see [Antigravity](antigravity.md). |

**For Codex hooks installed through a host**, review and trust the Diff Replay commands in Codex’s `/hooks` first. Then select **Trusted, enable** in Paseo or **I trusted it in /hooks — enable capture** in Orca. If you already installed the native plugin, check its status instead of adding duplicate hooks.

Restart the agent. You don’t need a separate hooks package if you installed from the interface. To turn capture off, choose **Disable hooks** or **Disable enhanced capture** in the same place. Do this before uninstalling Diff Replay if you want to remove the configuration. If you enabled the same tool on both platforms, disable it in both.

## Configure other backends manually

Use this option for backends without an install button, custom configuration directories or standalone CLIs. You’ll need macOS or Linux with Node.js, Git and Python 3.10 or later.

1. **Prepare the tools.** Extract `diffreplay-hooks.zip` and keep the entire `hooks` folder in a permanent location. For a source build, run `npm run build` from the repository root and use `plugins/hooks`. Run the next commands in the folder containing `hook.mjs`.
2. **Choose a backend.** Run `node hook.mjs --list` to see available IDs. Print the configuration for your backend. For example, for Kimi:

   ```sh
   node hook.mjs --config kimi
   ```

3. **Merge the settings.** The command only prints a snippet. Back up the file your agent actually uses, then merge the snippet. Append entries to existing lists instead of overwriting them. Generate a new snippet if you move the tools or change the Node.js path.
4. **Choose the capture source.** Skip this step for standalone CLI use. For an agent launched by Paseo or Orca, first confirm the hooks work, then add the backend ID in the location below and save. Keep existing IDs and separate them with commas, for example `kimi,cursor`.
5. **Start a new agent.** Select the same worktree in Diff Replay to review the task.

| Platform | Where to add the backend ID |
| --- | --- |
| Paseo | Settings → Plugins → Diff Replay → Change tracking → Installed trackers → Delegated backend IDs |
| Orca | Diff Replay → Settings → External backends |

These are common configuration locations. Use the directory for your active CLI profile.

| Backend ID | Configuration |
| --- | --- |
| `claude`, `claude-agent-teams`, `openclaude` | The tool’s `settings.json`. Claude Code defaults to `~/.claude/settings.json`. |
| `codex`, `cursor` | Each tool’s `hooks.json`. Codex defaults to `~/.codex/hooks.json` and requires trust in `/hooks`. |
| `gemini`, `qwen-code`, `qoder`, `qoder-cn`, `codebuddy`, `codebuddy-code` | Each tool’s `settings.json`. |
| `kimi`, `jcode` | Each tool’s `config.toml`. In Jcode, merge the commands into the existing `[hooks]` section if present. |
| `kiro` | Save a separate JSON file in Kiro CLI V3’s `hooks` directory. |
| `copilot` | Copilot CLI’s version 1 hooks file. |
| `droid`, `factory-droid`, `grok`, `devin`, `command-code` | The CLI’s `hooks` settings. Droid’s `hooks.json` takes precedence over the same settings in `settings.json`. |
| `muse`, `dsh`, `zcode` | The hooks file specified by Muse or DSH, or the `hooks` section of ZCode’s configuration. |
| `antigravity` | Defaults to `~/.gemini/config/hooks.json`. Don’t add another copy if you use the native plugin or enhanced capture. |

If history stops updating, remove the ID from the platform’s external tracker list and reopen the agent to resume default capture. To disable manual hooks completely, also remove the entries you added to the CLI configuration. Shell commands and scripts can still produce changes labeled **Unknown** when the writer can’t be identified.

## Commands without hook support

- **Interactive Orca terminal:** Open **History → Manual capture**, select a terminal in the workspace and choose **Start capture** before the task. Choose **End capture** afterward. The record covers the whole worktree, so some changes may come from elsewhere.
- **Local chat over ACP:** If you can customize the launch command, follow the [ACP guide](acp.md).
- **One-shot commands:** Run the following in the target project directory. Replace both paths and append the program’s normal arguments.

  ```sh
  node /path/to/hooks/task.mjs my-agent -- /path/to/my-agent
  ```

  `my-agent` is the backend name shown in history. The command after `--` runs as usual. One process invocation produces one history entry, even if the process accepts multiple prompts.

See the [backend guide](backends.md) for other tools.
