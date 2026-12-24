# Capture changes in Antigravity

[简体中文](../antigravity.md) · **English**

Install DiffReplay for [Paseo](paseo.md) or [Orca](orca.md), then follow the instructions for how you use Antigravity.

| Where you work | How to start |
| --- | --- |
| Paseo’s built-in Antigravity | Start an agent and send a prompt. When it finishes, choose **Review diff** on the conversation card. |
| Orca terminal | Capture is automatic. Open **DiffReplay → History** in the right sidebar. |
| Orca native chat | If Antigravity uses its default configuration, enable enhanced capture as described below, then start a new agent. |

## Enable enhanced capture in Orca

This can also help if terminal tasks sometimes make changes too quickly for Orca to record.

1. Open **DiffReplay → Backends** and select **Antigravity**.
2. Choose **Enable enhanced capture**. Once the panel confirms it’s enabled, restart the agent.
3. Finish a task, then select the same workspace in **History** and check the changed files.

This setting also records external agy sessions that share `~/.gemini/config/hooks.json`. **You don’t need the standalone plugin if enhanced capture is enabled.** Accounts with separate configuration directories won’t inherit this setting. If native chats are missing from history, use an Orca terminal or compare checkpoints saved before and after the task.

To return to the default, choose **Disable enhanced capture** on the same page and start a new agent. Do this before uninstalling DiffReplay from Orca.

## Use agy outside Paseo and Orca

Install the standalone plugin only if you run agy independently and haven’t enabled enhanced capture. Extract `diffreplay-antigravity.zip` and keep the entire `antigravity` directory. For a source build, run `npm run build` from the repository root and use `plugins/antigravity`. Make sure Node.js, Python and Git are available in the terminal.

Replace the example with the absolute path to that directory:

```sh
agy plugin install "/path/to/antigravity"
```

Restart agy, complete a task and check DiffReplay’s history for the same workspace. If background tasks are still running, recent messages may appear together in one turn. To disable the plugin, run `agy plugin disable diffreplay` and restart agy.
