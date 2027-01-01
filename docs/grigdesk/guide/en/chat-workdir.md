# Conversation working folder

The folder button in the header shows where the agent starts.
Its tooltip and menu show the full path and additional repositories. In GrigDesk Qt one compact
list with three modes chooses the project, folder, and task.

## Before you begin

The directory must exist on the selected server. Git is optional.
Projects and task working copies can supply their own roots.

## What to do

1. In a conversation without a task, choose a project in the header. Its main repository
   is selected by default. Open the working folder menu to choose another repository or an
   existing Git worktree, including one created by a pipeline. Search by path, repository, or
   branch. You can choose a worktree without linking the conversation to a task.
2. “No project” normally opens the server user's home folder. If the Windows server stores
   temporary files inside the user profile, GrigDesk creates `%USERPROFILE%\GrigDesk\Workspace`
   for new conversations without a project. This keeps temporary files outside the working
   folder for DeepSeek and GLM. Existing conversations keep their folders.
   For another directory, pick a recent folder or press “By path” and enter an absolute path.
   Filesystem root, the entire home directory entered manually, relative paths and `~/` notation are not accepted.
3. Check the current folder below the list. Additional repositories are marked in the project list.
   Additional paths outside the list appear below the current folder. Screen context alone does not change the folder.
4. If memory migration is required, choose “Compress the conversation and switch”, switch without a summary, or cancel.
   The dialog shows “Compressing context…” while it prepares the summary. You can draft in another window
   during the move. A new turn waits for completion.
5. Check the header and migration notice afterwards. If the response was lost, use the offered retry of that operation.

## Choosing a project, folder, and task in GrigDesk Qt

Click the project name, the folder button with the repository key and branch, or **+ Task**
(**#123** when a task is linked) in the conversation header. Each one opens its own list right
away. On a narrow screen the line below the title opens the folder of a free project with a
repository, the task when one is linked, and the project otherwise; **… → Workspace** opens the
same list. The top of the list switches between Project, Folder, and Task. Switching modes and
filtering send nothing.

The project list has **No project** and active projects with their avatar and main repository.
Clicking another project immediately selects its main repository. A project with folders has a
**Choose a folder in this project** arrow: it opens that project's folders without changing the
chat, and going back keeps the search. A saved arbitrary path is shown as a separate row; Qt
has no manual path editor.

On the **Folder** tab, projects with several repositories show **Repositories** on the left
and **Worktrees** on the right. The lists scroll independently. In a narrow window they stack,
and in a short, narrow window they share one list. A check mark identifies the current folder.
Search both groups by repository key, branch, or path. Use Left and Right to switch columns,
Up and Down to move between rows, and Enter to choose one.

The **Default** row follows the project setting. Use the pin beside it to keep the current
main repository or switch back to automatic selection. Clicking the current folder closes the
popup. Hover over a branch or select it to see the full worktree path. Check the repository
and path, then click **Switch**. When space is limited, the confirmation replaces the lists.
**Cancel** returns to the search results.

To leave a worktree, open **Folder** and click **Return to main working copy** above
the lists (**Return** in a narrow window). The button shows the repository and, if known,
the branch checked out in its registered folder. Click **Return** to confirm. The chat
moves back to that folder in the same repository. The worktree and its changes stay on disk.
The Git branch and the editor's folder stay unchanged.

To [create a worktree](qt-editor.md#worktrees), pick a repository from the dropdown beside
**+ Create worktree…** and click the button. With a single repository, click the button
directly. The dropdown only affects the new worktree. Check the branch name and path.
After creation, the client verifies the new copy in the chat catalog and offers to switch to
it. Cancelling leaves the new copy on disk and keeps the current chat and editor folders.
A new conversation started from the editor uses the open copy. To choose another branch,
use the new conversation's header.

A linked worktree gives the chat a single working root. Returning to the project folder
restores the other project repositories. Creation requires an updated server with the Code
plugin enabled. You can choose existing worktrees even when the plugin is disabled.

The task list shows the number, title, and a check for the current task; search accepts the
number with or without `#`, the title, and the profile. With a linked task, **Unlink #123** is
the first row and the task work copies determine the working folder. The bottom shows this
priority and the **Link #…**, **Switch to #…**, or **Unlink** action; unlinking shows which saved
folder returns. While a task is linked, worktrees cannot be selected or created, but the saved
project or repository can be changed explicitly as **Save for after unlinking** without removing
the task.

Escape, clicking outside the list, and Android Back cancel the choice before sending. While
writing, the row shows progress, repeat is blocked, and the error stays in the same list with
the search preserved. If the executor requires a memory transfer, complete the move in the main
app.

## Result

If the chat already has messages, changing the folder adds a system message showing the old and new paths.

The next ordinary turn starts in the confirmed folder. Selected task working copies take priority;
clearing the task restores the saved selection.
Choosing a worktree keeps the project and sets that folder as the conversation's only working root.
Explicit project selection also determines supervised database access. An ordinary path, even one matching
a repository directory, does not grant it. SSH is independent of the folder and project:
the agent sees all open sessions with Agent commands enabled. Each command needs confirmation
by default. [Skip confirmations in the SSH panel](plugins.md) applies across all chats
only to the session where you enabled it.

## Limits and recovery

Claude and Codex can continue after a folder change; DeepSeek/GLM, Kimi and Qwen may need new memory.
Changing the set of additional folders can also require memory migration.
In the DeepSeek, GLM, and Qwen executor settings, **Allow writing to additional working folders**
applies to the current chat's attached repositories, working copies, and turn artifact folder. It is on by default
for Qwen and off for DeepSeek and GLM. While the toggle is off, choosing a project with
several repositories shows a warning: the agent writes only to the main folder, the rest
stay readable. Modes without write access retain the read access
allowed by the executor's isolation policy.
On Windows, the DeepSeek and GLM setting grants write access to DSH file tools.
In workspace write mode, commands can write only to the main folder and their private
temporary folder. If an older conversation uses a profile that contains `TEMP`, create a new
conversation without a project or choose a project that does not contain `TEMP`.

If the original session no longer matches the executor settings, the dialog explains the refusal.
The current folder and memory are preserved. You can cancel or explicitly choose “Switch without a summary”.
An invalid explicit path does not silently switch the conversation.
Old chats for a deleted project registration keep their roots, but that registration cannot be selected again.
If the worktree was removed or its path now contains a different repository, the list shows
the saved copy as unavailable and does not change the folder silently. Choose another folder
before starting a new turn.
If Git cannot read an individual worktree or repository, the list keeps the registered
repositories and shows a worktree error with **Retry**. Reopening the list refreshes the catalog
as well. If Git is temporarily unavailable, the selected folder stays in place. Try again when
Git is available.

## Related articles

[Projects](projects.md) · [Memory](chat-context.md) · [Conversations](chats.md)
