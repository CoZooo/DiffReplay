# Ask an agent to trace or recover an edit

[简体中文](../mcp.md) · **English**

[Enable capture](cli.md) first. With MCP and the skill connected, you can ask your agent to show two different views of the same turn:

- **“Preview the changes to `src/retry.ts` in this turn.”** The agent shows the original diff (before → after). No write token is issued.
- **“Preview undoing this turn’s changes to `src/retry.ts`. Keep the logging I added later.”** The agent shows what undoing the edit would change (current → proposed). Writing the file requires separate approval.

## Connect through a plugin

If you use one of these plugins, restart the agent in a project with recorded history and ask “Use Diff Replay to show the last turn’s changes.” Access is read-only by default. No separate CLI or skill installation is required.

| Plugin | Where to use it |
| --- | --- |
| [Codex](codex.md), [Antigravity](antigravity.md) | Native plugins include MCP and the skill. Start in the project directory. |
| [Paseo](paseo.md) | Interactive sessions with MCP support connect automatically. Manage access under **MCP and Skill** in plugin settings. |
| [Orca](orca.md) | Choose agents and workspaces under **Settings → MCP servers → From plugins**. Use the `diffreplay` MCP prompt for the skill. |
| [OpenCode 2](opencode.md), [Pi](pi.md) | Standalone extensions register MCP and the skill. |
| [OMP](pi.md) | Invoke the skill with `/diffreplay`. The extension provides the tools directly. |

Use one connection per session. If you already configured a server or native plugin, disable the duplicate in [Paseo](paseo.md) or [Orca](orca.md).

## Manual setup

Use this option for a hooks-only setup, clients without a plugin, or a server bound to a specific project. Install `diffreplay-cli` and run the following from the project root. This example assumes Codex without the native plugin:

```sh
diffreplay skill install --project "$PWD"
codex mcp add diffreplay -- diffreplay mcp --project "$PWD"
```

The first command installs the skill in `.agents/skills/diffreplay/SKILL.md` without overwriting local edits. The second registers the server with Codex and binds it to that project. Ask a question in a session or select the skill with `$diffreplay`.

If you record to a custom history directory, run this instead of the second command from a terminal with `DIFFREPLAY_HOME` set. Otherwise Codex may search the default location and miss your records.

```sh
codex mcp add diffreplay --env "DIFFREPLAY_HOME=$DIFFREPLAY_HOME" -- diffreplay mcp --project "$PWD"
```

For other clients that support local stdio servers, use this configuration with the absolute path of your project root:

```json
{
  "mcpServers": {
    "diffreplay": {
      "command": "diffreplay",
      "args": ["mcp", "--project", "/path/to/project"]
    }
  }
}
```

Use the same account and history directory as the recorder. Each server is bound to its project. Use different server names for different projects.

## Search and review

By default, the server is read-only. Combine filters for file, date range, command, result, turn, agent, session, platform, backend, kind and status. Only saved history is searchable. A missing command or output cannot be reconstructed.

| Tool | Purpose |
| --- | --- |
| `diffreplay_search` | Find turns and steps, for example with `{"file":"retry.ts","command":"pytest","since":"2026-01-01","until":"2026-01-31"}`. |
| `diffreplay_view` | Inspect a `turnId`, `stepId` or `checkpoint`. Use a relative `path` to select a file. For turns and steps, choose a `side` (`before` or `after`). |
| `diffreplay_audit` | Review MCP activity for this project. |

Dates use UTC. You can also use ISO 8601 timestamps with a time zone or Unix milliseconds. Command and result filters must match the same step. Avoid secrets in search terms. Your client may share retrieved history with the model.

## Allow file recovery

In Paseo, enable file recovery in the plugin settings. For the other plugins, restart with `DIFFREPLAY_MCP_WRITE=1` in the server environment, for example `DIFFREPLAY_MCP_WRITE=1 codex`. For a manually registered CLI server, append `--allow-write` and reconnect. Keep tool approvals enabled.

- `diffreplay_undo` previews undoing changes in selected files from one turn or step. To undo a single hunk, supply one `path` and a `hunk` number starting at 1.
- `diffreplay_restore` previews reversing the same agent’s changes in the same session, newest first. Choose `before` to undo the target turn too, or `after` to keep it. Unrelated manual edits remain, so the result may differ from the historical snapshot.
- `diffreplay_redo` previews reversing a previous MCP operation using its operation ID and affected paths.
- `diffreplay_apply` takes the approved preview’s token and `confirm: true` on the same connection. File deletion needs separate approval and `confirmDelete: true`.

Use `path` for one file or `paths` for up to 100 files, for example `{"paths":["src/retry.ts","tests/retry.ts"]}`. List each project-relative path explicitly. Wildcards and whole-project restores are unavailable. Unclear authorship or a conflict in any selected file blocks the entire operation. Review the file history and preview again.

Undo, restore and redo previews require a `reason` and an `explanation` of 4–500 characters. For example, when asked to undo the implementation and test edits from a particular turn, the agent can first call `diffreplay_undo`:

```json
{
  "turnId": "replace with the turn ID from search",
  "paths": ["src/retry.ts", "tests/retry.ts"],
  "reason": "user_request",
  "explanation": "The user asked to undo the retry change and tests while keeping the logging they added later."
}
```

Without an explicit request, the agent needs evidence for each selected file from the target turn onward: at least three turns of edits (`long_range`), two failed steps (`repeated_errors`), or a failed step showing a regression (`regression`). Redo always requires a user request. After recovery, ask the agent to retry the edit and verify its work.

Open **Operations → MCP log** in Web or Orca, or run `diffreplay audit` to check the time, tool, result and related file for each call. Keep human approval enabled in the client for writes.

[CLI and Web](cli.md) · [Review and recovery](review.md) · [Storage and privacy](storage.md)
