# Conversation working folder

The folder button in the header shows where the agent starts.
Its tooltip and menu show the full path and additional repositories.

## Before you begin

The directory must exist on the selected server. Git is optional.
Projects and task working copies can supply their own roots.

## What to do

1. In a conversation without a task, choose a project in the header. Its main repository
   is selected by default. Open the working folder menu to choose another repository or an
   existing Git worktree, including one created by a pipeline. Search by path, repository, or
   branch. You can choose a worktree without linking the conversation to a task.
2. “No project” switches the conversation to the user's home folder. For another directory,
   pick a recent folder in the working folder menu or press “By path” and enter an absolute path.
   Filesystem root, the entire home directory entered manually, relative paths and `~/` notation are not accepted.
3. Check the current folder below the list. Additional repositories are marked in the project list.
   Additional paths outside the list appear below the current folder. Screen context alone does not change the folder.
4. If memory migration is required, choose “Compress the conversation and switch”, switch without a summary, or cancel.
   The dialog shows “Compressing context…” while it prepares the summary. You can draft in another window
   during the move. A new turn waits for completion.
5. Check the header and migration notice afterwards. If the response was lost, use the offered retry of that operation.

## Choosing a worktree in GrigDesk Qt

In a project chat without a task, click the branch or **Project folder** in the header.
On narrow screens the button is below the conversation title. Search by branch or path,
select a row, then click **Change chat folder**. The editor keeps its current tabs and folder.
If the agent needs a memory transfer, complete the move in the main app.

Click **New** to [create a worktree](qt-editor.md#worktrees). Check the suggested branch name
and path, then confirm the folder change in the chat. When starting a conversation, choose
**Separate worktree** or click the plus button next to the branch. If you cancel the chat
after creating the worktree, the folder remains on disk.

A linked worktree gives the chat a single working root. Returning to the project folder
restores the other project repositories. Creation requires an updated server with the Code
plugin enabled. You can choose existing worktrees even when the plugin is disabled.

## Result

The next ordinary turn starts in the confirmed folder. Selected task working copies take priority;
clearing the task restores the saved selection.
Choosing a worktree keeps the project and sets that folder as the conversation's only working root.
Explicit project selection also determines supervised database access. An ordinary path, even one matching
a repository directory, does not grant it. SSH is independent of the folder and project:
the agent sees all open sessions with Agent commands enabled. Every command needs separate confirmation.

## Limits and recovery

Claude and Codex can continue after a folder change; DeepSeek/GLM, Kimi and Qwen may need new memory.
Changing the set of additional folders can also require memory migration.
In the DeepSeek, GLM, and Qwen executor settings, **Allow writing to additional working folders**
applies to the current chat's attached repositories, working copies, and turn artifact folder. It is on by default
for Qwen and off for DeepSeek and GLM. While the toggle is off, choosing a project with
several repositories shows a warning: the agent writes only to the main folder, the rest
stay readable. Modes without write access retain the read access
allowed by the executor's isolation policy.
If the original session no longer matches the executor settings, the dialog explains the refusal.
The current folder and memory are preserved. You can cancel or explicitly choose “Switch without a summary”.
An invalid explicit path does not silently switch the conversation.
Old chats for a deleted project registration keep their roots, but that registration cannot be selected again.
If the worktree was removed or its path now contains a different repository,
choose another folder before starting a new turn.
If Git cannot read an individual worktree or repository, the menu shows the other verified worktrees.
Reopen the menu to refresh the list.
If Git is temporarily unavailable, the selected folder stays in place. Try again when Git is available.

## Related articles

[Projects](projects.md) · [Memory](chat-context.md) · [Conversations](chats.md)
