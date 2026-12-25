# Review an agent’s work by step

[简体中文](../steps.md) · **English**

**Turn** shows the net change from a request. **Step** shows the individual actions reported during that turn. Suppose an agent edits a function, runs a formatter and then runs tests. If you want to keep the edit but undo the formatting, start with the formatter’s step.

## Open a step

| Platform | Inspect one turn | Browse more turns |
| --- | --- | --- |
| [Paseo](paseo.md) | Select **View steps** on a conversation card or in **History**. | Select **All turns**. |
| [Orca](orca.md) | In **History**, open the turn’s **… → View steps** menu. | Select **All turns**. |

You can also select **Step** at the top of the DiffReplay panel. Check the selected worktree and clear any filters if you want to see other sessions.

## Read the timeline

The timeline uses separate lanes for user input, public assistant replies and tool calls, when available. Some backends also report subagents or nested calls. Select a marker to inspect its step. The list groups steps by turn so you can see the messages and actions around each call.

- **Timing and status:** Check the start and end times, duration and command exit code. A single timestamp doesn’t tell you how long an action took. Steps without timestamps are still available in the list.
- **Search:** Try a tool name, command or word from the output. Choose **Failures** in Paseo or set **Status** to **Failed** in Orca. Failed and canceled calls can still change files.
- **Command and arguments:** **Command** shows the reported command line. **Arguments** are the inputs to a tool, such as a path, search pattern or replacement text. A file editor might not use a shell command at all.
- **Result:** Use **Rendered** for structured data and multiline text, or **Raw** to inspect the saved content. Neither view runs commands in the output or recovers redacted or truncated content. An empty result is different from a result that was never reported.
- **Artifacts:** Review the associated file paths, then check the diff for additions, edits, deletions and staged changes. When tasks overlap, a path alone doesn’t establish which task made every change.

## Review, undo and restore

| Action | Paseo | Orca |
| --- | --- | --- |
| Compare files for one step | **Step diff** | **View changes** |
| Undo the step | **Preview step undo** | **Revert step** |
| Inspect saved versions | **Before step** / **After step** | **Before** / **After** |
| See the enclosing turn | **Turn diff** | **Turn changes** |

**Undo** tries to remove the selected change from the current version while preserving unrelated edits made afterward. To undo only a file or hunk, open the step diff and select it there. **Restore** returns the selected scope to the saved checkpoint and can overwrite later edits.

Check both the worktree and the Git staging area in the preview. Resolve conflicts or skip the affected paths, then preview again. Changes to the staging area require explicit approval. Deleting untracked files requires a second confirmation. To reverse an operation, open **Redo** and preview it. See [Review and recovery](review.md).

**If there’s no step diff:** Some backends report only a result or a turn’s net file changes. Without both snapshots, DiffReplay can’t compare or undo that step independently. Switch to **Turn** to inspect the wider change or compare available checkpoints. Older turns won’t gain step details retroactively.

## Step content and privacy

**Record turns only** is independent of the view mode. Turn it on in the Paseo panel header or Orca’s **History** tab to stop saving new steps, their content and intermediate snapshots. Saved steps stay available. If you switch it on mid-turn, capture stops on the next event. Switching it off resumes Step capture with the next turn. Apps sharing a history folder share this setting.

By default, DiffReplay saves available message text, commands, arguments and results locally. These can include sensitive information. DiffReplay masks recognizable sensitive fields, but it can’t detect every secret. Check raw content and screenshots before sharing them.

To stop saving content for new steps, merge the following setting into `~/.diffreplay/config.json` on the machine running the agent:

```json
{
  "captureStepContent": false
}
```

Tool names, timing, status, associated paths and file snapshots can still be saved. This setting doesn’t erase existing records or exclude file contents. If you keep content capture on, `maxStepBytes` limits each field to **65536 bytes (64 KiB)** by default. For file exclusions and history cleanup, see [Storage and privacy](storage.md).

[Backend support](backends.md) · [Home](../../README.en.md)
