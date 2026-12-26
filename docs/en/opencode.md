# Capture changes in OpenCode

[简体中文](../opencode.md) · **English**

For standalone OpenCode 2, use `diffreplay install opencode` with the [CLI](cli.md) or enable it in Web under **Settings**. Restart OpenCode. You can then skip manual plugin installation.

Install Diff Replay for [Paseo](paseo.md) or [Orca](orca.md), start a new agent and check **History**. For most sessions, that’s all you need.

Install the optional **OpenCode 2 plugin** to track OpenCode’s own sessions and messages or to capture tasks run in a separate terminal. If you use OpenCode 1, keep the default capture method.

## Install the OpenCode 2 plugin

1. On the machine running OpenCode, extract `diffreplay-opencode.zip` and keep the entire `opencode` directory. For a source build, run `npm run build` from the repository root and use `plugins/opencode`.
2. Open the `opencode.json` or `opencode.jsonc` file OpenCode uses. Append the directory’s absolute path to the `plugins` list, preserving any other entries and settings. For example:

   ```json
   {
     "plugins": ["/path/to/opencode"]
   }
   ```

3. Restart OpenCode. Run a small editing task in a separate terminal and check that the turn appears in Diff Replay’s history for the same workspace. If it doesn’t, check that the server and terminal use the same configuration, worktree and [history directory](storage.md).

## Search history

When you start OpenCode 2 directly in a project, the plugin registers [MCP and the skill](mcp.md). Try “Use Diff Replay to find the step that last changed the retry delay.” Access is read-only by default. To allow recovery, start with `DIFFREPLAY_MCP_WRITE=1 opencode`. Sessions managed by Paseo or Orca use the host settings.

## Switch the capture source

**Confirm the plugin can record on its own before switching.** These settings choose who records the session. They don’t install the OpenCode plugin. If you use both platforms, configure each one to avoid duplicate turns.

| Platform | Use the OpenCode plugin | Return to the default |
| --- | --- | --- |
| Paseo | In **Settings → Plugins → Diff Replay → Change tracking → Installed trackers**, add `opencode` to **Delegated backend IDs** and save. | Remove `opencode` and save, leaving the other IDs in place. |
| Orca | In **Diff Replay → Settings → External backends**, choose **Use installed OpenCode plugin**. | Choose **Use Orca for OpenCode** in the same place. |

Start or reopen the agent after switching. To disable the standalone plugin completely, also remove its path from OpenCode’s `plugins` list and restart OpenCode.

Messages canceled while queued don’t create records. If OpenCode processes several messages together, their changes may appear under the last one. If the conversation has no review button, look up the session in the workspace history.
