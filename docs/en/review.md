# Review and recover changes

[简体中文](../review.md) · **English**

Open a turn in **History**, select the files you want to inspect and choose **Preview changes**. If you only want to review the original edits, stop here.

| Source | Inspect selected files | From that preview, compare current files with the proposed result | Write files |
| --- | --- | --- | --- |
| A turn, step or other diff | **Preview changes** shows the original edits. | **Preview undo** shows which edits would be removed. | **Confirm undo** |
| A checkpoint | **Preview files** shows the saved contents. | **Preview restore** shows what those versions would replace. | **Confirm restore** |

Neither preview changes your files. Choose **Cancel** in the undo or restore preview to return to the original preview. To adjust the file list, choose **Back to selection**. The files you checked stay selected.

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

Open **File history** and choose a turn. Select **Before turn** or **After turn** to read the file at that point.

For example, turn 2 changed a value from 45 to 60, then turn 3 changed it to 90. For turn 2, **Before turn** shows 45 and **After turn** shows 60.

To return to that version, choose **Preview file restore**, review the diff and confirm. You can restore it in one operation regardless of how many edits came later.

Restoring a file replaces later edits to it, including manual ones. For recognized renames, the preview shows the original and current paths and keeps the current filename. If the file was absent at the selected point, restoring that version deletes the file. Check both names separately if a rename cannot be identified reliably.

## Undo, restore or redo

- **Undo** removes the changes in selected files or a hunk in one file while trying to preserve unrelated later edits.
- **Restore file** returns selected files to saved versions. Choose a version from file history or open a checkpoint and choose the files.
- **Redo** reverses an earlier operation. Open **Actions** in Paseo or **Operations → Redo** in Web or Orca, select the operation and preview the result.

For example, suppose the first turn changed the retry count and the next added logging to the same file. To undo only the retry change, open the first turn’s diff and select that hunk. To remove the logging too, select **Before turn** for the first turn and choose **Preview file restore**.

## Check what will change

Check each path and compare the current and proposed contents before applying. Deleting a file requires a second confirmation.

Resolve conflicts or deselect the affected files. If a file changes before you confirm, preview the undo or restore again.

[FAQ](faq.md) · [Storage and privacy](storage.md) · [Home](../../README.en.md)
