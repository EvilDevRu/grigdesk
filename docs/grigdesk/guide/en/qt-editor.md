# Editor in GrigDesk Qt

In the [GrigDesk Qt client](installation.md), choose Editor on the left or press Ctrl+Shift+1.
On narrow screens open Sections. Demo mode lets you edit sample files and make practice
commits in memory. The changes disappear when you quit. On Android,
[pair a computer](connections.md) to work with its files.

## Open a working tree

Check the computer in the top bar, then the project, repository and working tree at
the top of the window. The editor uses the selected chat’s working directory on first
open when available. The Code plugin must be enabled on the server to work with real files.
Files open read-only if the server does not yet support saving from the editor.

Click the project icon or name. On narrow screens, tap the repository name.
In **Open a working tree**, choose a project and search by repository, branch or path.
Your tabs stay open while you browse projects.
Click the count beside a repository to collapse or expand its other working trees.
Search includes collapsed trees. A check mark identifies the open tree. Use Refresh to reload the list.

Press ↑ or ↓ to highlight a row. Check or copy its full path at the bottom of the window.
Press Enter or click the row to open the working tree. If you have unsaved changes, the editor
asks you to confirm the switch. Press Esc to close the picker without switching folders.
If the project menu is open, pressing Esc closes that menu first.

Click the branch name to list other working trees.
In the main checkout, you can also view
the latest commits of other branches if the server supports it. Viewing a commit leaves
your checkout unchanged. On Linux, you can start a manual sandbox
in [Sandboxes](sandboxes.md#sandboxes-in-grigdesk-qt) and open its working tree in the editor.

Expand a folder under Files and choose a file. The plus button above the tree creates an
empty file at a relative path in an existing folder. Each tab keeps its own text and undo
history while the window is open. Open two files and use the split button to the right of
the tabs to view them side by side. Drag the divider to adjust their widths. Click the
path above the code to reveal the file in the tree.

While a file or Git comparison is loading, the editor shows the file name and a progress bar.
If you select another file, the editor cancels the previous request and opens the new file.

## Worktrees

Expand **Worktrees** above Files to see the working copies of this repository.
A check mark indicates the editor folder. A number next to a branch counts changed files.
Labels identify chats, sandboxes and pipelines. In a long list, click the magnifying glass
to filter by branch or path. On short screens, select Files first.

1. Click **New**. Choose a base branch and name your new branch. To use a local branch,
   choose **Existing branch**. If it is checked out, the client offers to open its folder.
2. Check the commit and the path on the selected computer. Use a new folder next to the main
   checkout. Uncommitted changes, including staged files, stay in the source folder.
3. Choose what to do after creation. You can open the worktree, prepare a new chat or stay
   in the list. You decide when to send a message.

Select a row to change the editor folder. If you have unsaved edits, cancel the switch
and save the tabs you need. Use the row’s **…** menu to view Git changes or start a new
chat in that worktree. Change the [current conversation’s folder](chat-workdir.md) in the chat.

To remove a worktree, open another folder in the editor first. Choose **Remove worktree…**
from the **…** menu, check the path and confirm. The branch is kept. The main checkout and
folders used by a project, sandbox, pipeline, active agent or unarchived chat are protected.
If the folder contains edits, new files or ignored files, keep what you need elsewhere and
refresh the list. If the sandbox registry is unavailable, try checking again later.
After a lost connection, check the result before retrying.

## Editor shortcuts

| Keys | Action |
|---|---|
| Ctrl+P or press and release Shift twice on its own | Open a file by name or path |
| Ctrl+Alt+N | Create a file |
| Ctrl+S, Ctrl+Shift+S | Save the current tab or all modified tabs |
| Ctrl+Tab, Ctrl+Shift+Tab | Next or previous tab |
| Ctrl+W, Ctrl+F4 | Close the comparison or the active tab |
| Ctrl+Alt+V | Split the editor or return to a single pane |
| Ctrl+F, Ctrl+H | Find or replace in a file, including regular expressions |
| F3, Shift+F3 | Next or previous match |
| Ctrl+G | Go to a line, for example `18:9` for column nine |
| Ctrl+Shift+F | Search the project with at least two characters |
| Ctrl+D | Select a word, then add the next match |
| Ctrl+/, Tab, Shift+Tab | Toggle a line comment, indent or outdent |
| Ctrl+Space | Show completions |
| F12, Ctrl+click, Shift+F12 | Go to a definition or find references |
| Alt+1, Alt+9 | Show the file tree or Git |
| F7, Shift+F7 | Next or previous change |

If Ctrl+Space switches the input method on Linux, open the … menu above the code
and select Complete identifier.

Scroll through the code with the mouse wheel or trackpad. Line numbers and Git change markers
move with the text while the caret stays at its original position in the file.
Arrows by the line numbers fold indented blocks. Esc dismisses completions or search,
clears additional cursors, or returns from a comparison or chat overlay. With focus in
the chat, Ctrl+F searches the conversation.

## Saving changes

The editor supports UTF-8 text up to 1,500,000 bytes. It preserves a BOM and consistent
LF or CRLF line endings. Files with mixed or special line separators open read-only.
Internal folders, links and binary files are unavailable.
If the server loses write permission after you open a file, the editor marks the file as read-only.

The client checks the open file on disk. A clean tab reloads when the file changes.
If you also made edits, use Compare. Reload from disk replaces the tab contents.
Save my version replaces the version you reviewed on disk. Both actions require
confirmation. Another external change will block the save again. Save the tabs you
want to keep before closing the window or switching working trees.

## Highlighting and completions

The file name determines the language. Syntax highlighting runs locally. Ctrl+Space
completes names from the current file. F12 looks for matching declarations in the project.
On Linux, choose This computer and click LSP in the status bar for completions and diagnostics.
Switching computers stops the local language server.
The client shows the executable path and working directory. Allow this only for trusted
projects. A language server can see the active document, including unsaved edits, and may
run project tools.

Install the program on PATH before starting the client. Examples include `intelephense`
for PHP, `typescript-language-server` for JavaScript and TypeScript, `gopls` for Go,
`pyright-langserver` for Python, `clangd` for C and C++, and `qmlls` for QML.
Features depend on the server and your project configuration. Click the problem count
to jump to a line and read its message. Click the server name to stop it. Switching
working trees requires fresh approval.

## Git and chat

An underline in the accent color marks the active Files, Search, or Git tab in the sidebar.

Open **Git → Changes**. Each group shows the file count and totals for lines added (`+`)
and deleted (`−`). These totals stay visible when you collapse a group.

- **Staged** shows changes ready for the next commit. Click `−` to unstage and keep them on disk.
- **Working tree** shows unstaged edits to tracked files. Click `+` to stage them.
  If you stage only part of a file, each group counts its own changes.
- **Untracked** shows new files marked `?`. Click `+` or **Start tracking**.
- **Conflicts** lists files that need attention. After editing and saving, choose
  **Mark as resolved**. Review the list before staging.

Select **Show files as a tree** to the left of the refresh button.
Click a folder to collapse or expand it. The number on the right counts all changed files
in the folder and its subfolders. You can collapse folders independently in Working tree
and Staged. Select **Show files as a list** in the same spot to switch back. Switching views
keeps your comparison open and preserves your draft commit message. The client remembers
your choice on this device and also uses it for the files in a commit or branch.

Right-click a file, folder or group, click **…**, long-press or use Shift+F10 in the list.
Folder actions include nested files in the current group, even in collapsed folders.
Filter by name or path to limit actions to matches. **Collapse all** and **Expand all**
are next to the filter field.

Ctrl+click selects multiple items, Shift+click selects a range and Ctrl+A in the list
selects the current group. A folder marked `2/3` has two of its three files selected.
On a touch screen, choose **Select** from the menu, then tap
the other rows. Use the selection bar to stage or unstage files or choose **… → Show
combined diff**. You can copy the diff. If it is truncated, select fewer files.
The commit button counts all staged files.

In **Untracked**, add up to 500 files or one folder to the root `.gitignore` to create
a rule you can commit. **Ignore locally** writes to `.git/info/exclude` for all linked
working trees of this repository on the server. Both actions keep the files on disk.
Deleting an entire folder requires an empty filter and a folder free of tracked,
ignored or private files, links and nested Git repositories.
See [Code and Git](code.md) to discard unstaged edits or restore deleted files.

Choose a working tree or staged file. Switch between side-by-side and unified
views. Double-click a line in the new version to open the file. Select a hunk to stage
or unstage it. If partial staging is unavailable, review and stage the entire file.
For conflicts you can compare the base, ours, theirs and working tree versions. Edit
the result in the file itself.

In a short window, scroll to the end of the changes to enter a commit message.
When you make the window taller, the form stays below the list. If you resize the
window while typing, you can continue at the same position without clicking the field again.

A commit uses the index. Review the file list, message and amend option before confirming.
Generating a message sends staged changes to the configured model after confirmation.
The server checks the index and HEAD before the action and again after successful generation.
If a check finds a change, review the updated list and confirm again. On older servers
the confirmation dialog warns you when this check is unavailable.

Use `fetch`, `pull` and `push` to synchronize with a remote. History can search by
subject or hash among the last 200 commits. Entire branch compares the commits of a linked
working tree with its common ancestor with the main branch. The main checkout uses
its upstream.

To start a [new chat](chats.md) in the current working tree, select **+** next to **Agent chat**.
If you see a clock, GrigDesk has received your request. You don't need to click again.

Select code and open the context menu or the … button above the file. Add the selection
to chat, ask for an explanation, request a refactoring suggestion or ask for tests.
Without a selection, the current line is used. If the open conversation belongs to a different
working tree, the editor starts a chat for the current one. Check the folder and draft before sending.

In a project chat, select **Open in editor** below a reply. The number on the button
counts distinct paths reported by the agent’s tools. The Git panel groups files by
working tree in a single list. The editor shows the first available file’s working
tree or staged changes. If there are no changes, it opens the file itself.

Select a file name to open its contents. To view a diff, select the changes below the
name or the compare icon next to a file in another working tree. If you have unsaved
edits, you can cancel the switch and save them first. A warning appears if some paths
could not be matched to a working tree.

The diff shows current changes,
including later edits and changes by others. A file can remain on the list even when
it no longer has any Git changes.
