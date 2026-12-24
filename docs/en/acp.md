# Record local ACP chats by turn

[简体中文](../acp.md) · **English**

Start with DiffReplay for [Paseo](paseo.md) or [Orca](orca.md). If each prompt already has its own history entry, keep the default settings. For Claude Code, Gemini CLI, Qwen Code and Codex, try [enhanced capture](hooks.md) first. [Antigravity](antigravity.md) works by default in Paseo and has an **Enable enhanced capture** option in Orca.

Use this guide for a **local agent that runs ACP over standard input and output (stdio)** and lets you change its launch command. For example, you can save the workspace before each prompt reaches Kimi, without installing Kimi command hooks. Choose the instructions for your platform. Don’t use both the ACP proxy and command hooks for the same session.

## Prepare the command

Extract `diffreplay-hooks.zip` and keep the entire `hooks` folder. For a source build, run `npm run build` from the repository root and use `plugins/hooks`. The machine launching the agent needs Node.js, Git and Python 3.10 or later.

The examples below use Kimi. You’ll need absolute paths to Node.js, `acp.mjs` and Kimi. Run `command -v node` and `command -v kimi` to locate the executables. Replace `/path/to/hooks/acp.mjs` with the path inside the extracted folder or the absolute path to `plugins/hooks/acp.mjs` in a source build.

## Paseo: add a separate Kimi option

1. Open Paseo’s configuration file, usually `~/.paseo/config.json`. Add the `kimi-tracked` entry below to `agents.providers`, replacing all three paths. Keep your existing settings.

   ```json
   {
     "agents": {
       "providers": {
         "kimi-tracked": {
           "extends": "acp",
           "label": "Kimi · DiffReplay",
           "command": [
             "/path/to/node", "/path/to/hooks/acp.mjs",
             "--platform", "paseo", "--backend", "kimi-tracked", "--",
             "/path/to/kimi", "acp"
           ]
         }
       }
     }
   }
   ```

2. Run `paseo reload`.
3. Open **Settings → Plugins → DiffReplay → Change tracking → Installed trackers**. Add `kimi-tracked` to **Delegated backend IDs** and save. Separate IDs with commas.
4. Start a new agent and choose **Kimi · DiffReplay**. Your original Kimi option remains available.

## Orca: change Kimi’s chat command

1. Save a copy of Kimi’s original **Command**. Replace it with the following line, substituting all three paths:

   ```text
   /path/to/node /path/to/hooks/acp.mjs --platform orca --backend kimi --only acp -- /path/to/kimi
   ```

   Orca appends `acp` automatically. Don’t add it a second time. With `--only acp`, the proxy records ACP chats and leaves ordinary Kimi terminal sessions alone.

2. If you use Kimi **only for ACP chats**, add `kimi` under **DiffReplay → Backends → External backends** and save. This also turns off Orca’s automatic terminal capture for Kimi. If you use Kimi in the terminal too, leave the external backend list unchanged.
3. Start a new Kimi chat. Select the same worktree in DiffReplay’s **History** to see changes.

Orca’s Kiro and DSH chats don’t use this custom command. Use [command hooks](hooks.md) instead and keep default capture enabled until those hooks are working.

## Other agents and troubleshooting

Use the agent’s own launch command and backend ID. In this template, brackets indicate optional arguments:

```text
node /path/to/hooks/acp.mjs --platform PLATFORM --backend BACKEND_ID [--only ARGUMENT] -- PROGRAM [ARGS...]
```

- **Different launch flags:** If your agent enters chat mode with `--acp`, use `--only --acp`. If the platform doesn’t append the required arguments, put the complete command after `--`.
- **Missing records:** Check that the new session uses the updated command and that the agent and plugin share a machine, user account and worktree. This method doesn’t support HTTP or WebSocket connections.
- **Duplicate turns:** Check for command hooks or another capture method running at the same time. Some agents treat a follow-up during a running task as a separate turn, so the two turns can overlap.
- **Return to defaults:** Select the original provider in Paseo or restore the previous **Command** in Orca. Remove the delegated ID you added and reopen the agent. Existing history remains available.
