# Storage and privacy

[简体中文](../storage.md) · **English**

History stores absolute worktree and Git common directory paths for the overview. The [CLI and Web UI](cli.md) use the same records. Run `diffreplay add DIR` once to register older projects.

Each worktree has a separate SQLite database on the agent host, at `~/.diffreplay/<worktree-id>/history.sqlite3` by default. The worktree ID comes from its absolute path. In WSL, `~` refers to your Linux home directory.

History includes recoverable file contents and has no separate encryption. Protect this directory as you would your source code. Keep it outside your projects and out of Git.

## What gets saved?

In Git repositories, Diff Replay captures tracked files and new files that Git doesn’t ignore. Each worktree has its own history.

Diff Replay skips common compiler caches and intermediate files such as `.gradle/`, `.kotlin/sessions/`, `build/intermediates/`, `CMakeFiles/`, `target/debug/incremental/`, `obj/Debug/`, `.next/cache/`, `*.tsbuildinfo`, `*.class` and `*.o`. These rules also apply to nested directories and projects without Git. Historical diffs and totals hide matching files without deleting them from disk or rewriting saved snapshots.

A directory named `build`, `dist`, `target` or `bin` is not excluded by name alone. To skip additional generated directories, add their paths to `exclude` below.

Diff Replay excludes common key files, `.env` files and their variants, and directories such as `node_modules`. These rules can’t detect passwords or tokens embedded in ordinary source files. Exclude any other sensitive paths **before** you start recording. New exclusions don’t erase earlier snapshots.

## Customize capture

To keep only net changes per turn, open **Settings** in the top right of Web or Orca and enable **Record turns only**. In Paseo, use **Settings → Plugins → Diff Replay → Change tracking**. This applies to all projects sharing the same history directory.

The defaults work without a configuration file. To change them, create or edit `~/.diffreplay/config.json`. This example excludes generated files, private files and names ending in `.local`:

```json
{
  "exclude": ["generated/*", "private/*", "*.local"],
  "maxFileBytes": 33554432,
  "retentionDays": 90
}
```

| Setting | Effect |
| --- | --- |
| `exclude` | Matches project-relative paths or file names. Wildcards are supported. |
| `turnOnly` | Defaults to `false`. Stops capturing new steps, preserving turns, manual checkpoints and existing history. |
| `maxFileBytes` | Maximum size for text diffs, in bytes. The default is 32 MiB. [Larger files](large.md) can still be restored in full. |
| `retentionDays` | Number of days to keep when you manually clean up history. The default is 90. Changing this value doesn’t trigger deletion. |

## Reclaim disk space

Run `diffreplay compact` in your project to check the database size and unused file cache. Once tasks and recovery operations finish, run `diffreplay compact --confirm` to compact the current worktree’s database. This compresses older long messages and tool output, removes unused file data and keeps turns, steps, checkpoints and redo history. Large databases may need time and temporary disk space.

Paseo uses the current turn’s public conversation history to fill in missing messages and tool results. Saved file versions remain available for review and recovery in the same worktree even if you delete the conversation.

## Share or keep history

Paseo, Orca, Web and the CLI can show the same records when they share the same host, user account, worktree and history directory. To use a different directory, set `DIFFREPLAY_HOME` to the same absolute path before starting each app. Put `config.json` there too. Changing this setting doesn’t move existing records.

History stays on disk when you uninstall the plugin. When upgrading, update both platform plugins and any separate capture tools you use. An upgrade can’t recover file contents that weren’t saved originally.

[Review and recovery](review.md) · [FAQ](faq.md) · [Home](../../README.en.md)
