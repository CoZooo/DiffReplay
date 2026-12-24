# Review and recover changes

[简体中文](../review.md) · **English**

To undo an agent’s work, find the relevant turn in **History**. To review all uncommitted changes, open **Workspace**.

## Choose what to compare

| Question | Where to look |
| --- | --- |
| What changed in one turn? | Open the turn to compare the files immediately before and after it. |
| What did the session change up to a particular turn? | Choose the cumulative view through that turn, or select the session to see all its changes. |
| What did an agent change across sessions? | Open the agent’s cumulative diff. |
| When did a file change? | Open its file history or filter by repository-relative path. After a rename, search both the old and new paths. |
| What changed between two points in time? | In **Checkpoints**, select A as the starting point and B as the endpoint, then compare them. |

A turn shows changes observed during that time. Session and agent totals exclude changes that can be attributed to someone else. Check the source labels when people or agents edit the same file at once. To see everything, including manual edits, compare checkpoints.

## Undo, restore or redo

- **Undo** removes a specific hunk, file change or turn while trying to preserve unrelated later edits. Before undoing a session, check its cumulative diff.
- **Restore** returns a file or a whole checkpoint to a saved state. A full restore can affect files added later and other people’s edits.
- **Redo** reverses an earlier operation. Open **Actions** in Paseo or **Redo** in Orca, select the operation and preview the result.

For example, suppose the first turn changed retry logic and the next added tests. Revert the first turn to keep the tests. Restore the checkpoint from before the task to roll back both changes.

## Check what will change

One file can have both staged and unstaged edits. To change only what will go into the next commit, select the **staging area**. To change only files on disk, select the **working tree**. Reverting a whole range or restoring a full checkpoint may affect both. Neither operation moves your branch or rewrites Git history.

Compare the current and proposed versions of each file before applying. Writes to the staging area require explicit approval. Deleting untracked files requires a second confirmation. Resolve conflicts manually or skip those files, then preview again. If a file changes while you’re reviewing it, generate a new preview.

[FAQ](faq.md) · [Storage and privacy](storage.md) · [Home](../../README.en.md)
