# Code and Git

Use the [Qt editor](qt-editor.md) to work with project files and Git history.
The working tree stays on the selected computer when you switch devices.

## Before you begin

Register the project and its repository path, then enable the Code plugin.
Check the computer, project, branch and working tree before changing files.
In demo mode, changes stay in window memory only.

## What to do

1. Open Editor or press Ctrl+Shift+1. In a narrow window, use Sections.
2. Select the repository name and choose the working tree you need.
3. Open Files or Search. Double-clicking a line in the new version of a diff
   opens that file in the editor.
4. Open **Git → Changes**. **Staged** at the top shows the contents of the next commit.
   **Working tree** shows unstaged changes to tracked files. A file can appear in both
   groups. New files and conflicts have separate groups.

## Add files or discard edits

- Click `+` in **Untracked** to start tracking a new file and stage it. Click `−`
  in **Staged** to unstage it and keep the file on disk.
- Switch to the tree to work with a folder. Click `+`, `−` or **…** on the folder row.
  Review the list before confirming. The [editor](qt-editor.md#git-and-chat) also lets
  you select several files and inspect their combined diff.
- In **Working tree**, choose **… → Discard changes** to restore the version from the
  index. For example, if you staged one hunk and then edited two more, discarding changes
  keeps the first hunk and removes the last two edits.
- For untracked files you can add ignore rules or choose **Delete untracked files**.
  Deleting an entire folder requires a check of all its contents.

Discard and restore require a Linux server. After discarding or deleting, click
**Restore files** above the list. Clear any selection first. The server keeps the last
copy for each of the four most recent working trees in memory for up to an hour. Another discard or
deletion in this working tree, or a server restart, clears the previous copy. Restoration
checks the branch, commit, index and state of the selected files. Save open edits first.
The recovery limit is 32 MiB per operation: a single file above the limit cannot be rolled back
or deleted from the editor — use the terminal.

## Prepare and push a commit

1. Review your changes. Stage the files or supported selections you need.
   For a conflict, compare versions, edit and save the file. Check the result and choose
   **Mark as resolved** in **Conflicts**.
2. Enter a commit message. If you ask for a generated message, the configured
   model receives the staged changes after you confirm.
3. Verify the file list and the option to amend the previous commit.
   If the index or HEAD changes during review, check the selection again.
4. After committing, check the history. Use `fetch`, `pull` and `push`
   to work with a remote repository. Check the destination before pushing.

## Result

Search the most recent 200 commits by subject or hash.
Changes you left out of the commit remain in Changes.

## Limits and recovery

If the connection drops, preserve any unsaved text. Check the index and history
after reconnecting. A missing reply does not establish whether the command ran.
To work in an isolated copy, open [Worktrees](qt-editor.md#worktrees)
or [Sandboxes](sandboxes.md).

## Related articles

[Editor](qt-editor.md) · [Projects](projects.md) · [Conversations](chats.md)
