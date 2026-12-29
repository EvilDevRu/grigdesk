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
4. Open Git to review changes. Working tree shows unstaged changes.
   The index contains the changes for your next commit.
   A file can appear in both groups.

## Prepare and push a commit

1. Review your changes. Stage the files or supported selections you need.
   For a conflict, compare versions, edit the file and review the result.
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
