# Large and binary files

[简体中文](../large.md) · **English**

Diff Replay can restore files even when a line-by-line comparison isn’t available. For images, archives and files over the text diff limit (32 MiB by default), history shows the change type, file size and content hash.

| File type | Review | Restore |
| --- | --- | --- |
| Text within the size limit | Unified, side by side or full text | One hunk or the entire file |
| Binary or over the limit | File details and hashes | Entire file |

## Restore a file

In **Checkpoints**, open a file to check its path and size. To inspect several files together, select them and choose **Preview files**. To replace the current files, select **Preview restore** on that page, review the changes and choose **Confirm restore**.

If reverting a file change would conflict with later changes, Diff Replay won’t automatically merge the file. To keep a recoverable copy of the current version, create a checkpoint before restoring an older one.

Large files and frequently regenerated outputs can take more time and disk space to capture. Use [exclusion rules](storage.md) to skip generated files you don’t need. Diff Replay won’t save new versions of excluded files.
