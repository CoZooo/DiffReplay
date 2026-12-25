# Storage and privacy

[简体中文](../storage.md) · **English**

History stores absolute worktree and Git common directory paths for the overview. The [CLI and Web UI](cli.md) use the same records. Run `diffreplay add DIR` once to register older projects.

DiffReplay saves history on the machine running the plugin, under `~/.diffreplay` by default. It includes recoverable file contents and has no separate encryption. Protect this directory as you would your source code. Keep it outside your projects and out of Git.

## What gets saved?

In Git repositories, DiffReplay captures tracked files and new files that Git doesn’t ignore. You can review the working tree and staging area separately. Each worktree has its own history.

DiffReplay excludes common key files, `.env` files and their variants, and directories such as `node_modules`. These rules can’t detect passwords or tokens embedded in ordinary source files. Exclude any other sensitive paths **before** you start recording. New exclusions don’t erase earlier snapshots.

## Customize capture

For turn-level changes only, enable **Record turns only** at the top of the Paseo panel or in **Change tracking**. In Orca, use **History**, **Steps** or **Backends**. This choice applies to both apps and all projects sharing the same history directory.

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

## Share or keep history

Paseo and Orca can show the same records when they run under the same user account and use the same worktree and history directory. If your platform supports custom environment variables, set `DIFFREPLAY_HOME` to choose another directory. Put `config.json` there too. Changing this setting doesn’t move existing records.

History stays on disk when you uninstall the plugin. When upgrading, update both platform plugins and any separate capture tools you use. An upgrade can’t recover file contents or staged versions that weren’t saved originally.

[Review and recovery](review.md) · [FAQ](faq.md) · [Home](../../README.en.md)
