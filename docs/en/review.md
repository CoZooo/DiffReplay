# Review and recover changes

[简体中文](../review.md) · **English**

To undo an agent’s work, find the relevant turn in **History**. To review all uncommitted changes, open **Workspace**.

## Choose what to compare

| Question | Where to look |
| --- | --- |
| What changed in one turn? | Open the turn to compare the files immediately before and after it. |
| What did the session change up to a particular turn? | Choose the cumulative view through that turn, or select the session to see all its changes. |
| What did an agent change across sessions? | Open the agent’s cumulative diff. |
| When did a file change? | Open file history or filter by repository-relative path. Diff Replay follows recognized renames. |
| What changed between two points in time? | In **Checkpoints**, select A as the starting point and B as the endpoint, then compare them. |

A turn shows changes observed during that time. Session and agent totals exclude changes that can be attributed to someone else. Check the source labels when people or agents edit the same file at once. To see everything, including manual edits, compare checkpoints.

## Roll back a single file

Open **File history** and select any turn that changed the file. Choose the working tree or the staging area if the turn changed both. You can restore an earlier version in one operation, regardless of how many edits came later.

For example, turn 2 changed a value from 45 to 60, then turn 3 changed it to 90. Select **Before turn** for turn 2 to restore 45, or **After turn** to restore 60.

In Paseo, select the before or after restore action below a turn. In Orca, browse with **Older turn** and **Newer turn**, select a side and choose **Preview file restore**. After applying, you can continue to an older version or redo the operation. Every write needs a fresh preview and confirmation.

Only the selected file and layer change. Later edits to that file, including manual ones, will be replaced. For recognized renames, the preview shows the original and current paths and keeps the current filename. If the file was absent, restoring that version removes the file or its staged entry. Check both names separately if a rename cannot be identified reliably.

To restore the **entire workspace**, clear the file filter and use the before or after action in **Details** or the turn’s **…** menu. This may affect multiple files and staged changes.

## Undo, restore or redo

- **Undo** removes a specific hunk, file change or turn while trying to preserve unrelated later edits. Before undoing a session, check its cumulative diff.
- **Restore** returns a file or a whole checkpoint to a saved state. A full restore can affect files added later and other people’s edits.
- **Redo** reverses an earlier operation. Open **Actions** in Paseo or **Redo** in Orca, select the operation and preview the result.

For example, suppose the first turn changed retry logic and the next added tests. Revert the first turn to keep the tests. Restore the checkpoint from before the task to roll back both changes.

## Check what will change

One file can have both staged and unstaged edits. To change only what will go into the next commit, select the **staging area**. To change only files on disk, select the **working tree**. Reverting a whole range or restoring a full checkpoint may affect both. Neither operation moves your branch or rewrites Git history.

Compare the current and proposed versions of each file before applying. Writes to the staging area require explicit approval. Deleting untracked files requires a second confirmation. Resolve conflicts manually or skip those files, then preview again. If a file changes while you’re reviewing it, generate a new preview.

[FAQ](faq.md) · [Storage and privacy](storage.md) · [Home](../../README.en.md)
