# Code and Git

In the main app, Code shows files, Git changes and commits in registered repositories.
Source and comparison viewing are read-only.
In the separate Qt client, open [Editor](qt-editor.md) on the left.

## Before you begin

Enable the tool and register project paths. Git actions require an available repository on the server.
The picker shows active project names and icons. You can search by name or ID.
A direct link can open a file from an archived project.

## What to do

1. Open Code and choose project, repository and working copy.
2. In Files, select a document or search paths/content with at least two characters. Results open the matching line.
3. In Changes, compare index against HEAD and working tree against index. A file can appear in both groups.
   Choose a file or Overview.
4. In Commits, select a range; Shift adds an interval. Include current adds working changes only to a range ending at HEAD.
   Entire branch needs an available base.
5. Switch side-by-side/stacked above the editor. Diff view contains whitespace, context and wrapping.
   F7/Shift+F7 move through blocks and then neighbouring files in the group.
6. Use Reviewed, progress and next-unreviewed navigation. Code actions offers block selection, feedback,
   explanation and partial staging; Agent feedback opens separately. Narrow layouts use icons with tooltips.
   Stage, revert and commit only within the displayed scope after reading warnings and confirmations.
7. Ask agent creates a separate editable draft with files/changes without sending it. Link copies path and available position.

When you open Code or switch working copies, the loading layout follows the active tab.
In Files, you can use the tree while Git badges load. Changes and Commits appear once Git data is available.
On Android, a rounded blue highlight marks the active tab on the left rail, as in the sidebar.

Search paths above the change tree; the funnel opens status filters.
Tree actions collapses/expands directories or reveals the open file. Filtering shows results and clear controls.
Ctrl/Meta, Shift or row-selection buttons select multiple files and reveal an action bar with count and clear selection.

## Files, quick open and appearance

Open ordinary files in a strip of up to 12 tabs. Click a tab to switch and its cross to close.
Opening a thirteenth file evicts the first tab. Lists are saved separately for each project,
repository and working copy. Closing the last tab clears the editor; diffs keep their existing
navigation. Opening a file expands its ancestors and scrolls its row into view. If search or
a narrow editor hides the tree, show the navigator and clear search to reveal the row.

Choose Quick open file or press Ctrl/Cmd+P in the file panel. Enter part of a path to see up
to 50 case-insensitive matches, including available untracked files, after a short delay.
Use arrows to select, Enter or a click to open, and Escape to close and return focus.
Errors offer retry; no matches is a separate state. The shortcut leaves inputs and other dialogs alone.

Content search above the tree starts with two characters. Ignore case and Whole word change
content matches; path matching stays case-insensitive. Flags are saved on the device.
Icons identify file types in the tree, search and tabs. In File view, enable Minimap or Sticky scroll
and scroll nested code to see block headers at the top. Both options start disabled and are saved;
they do not change comparison preferences.

## Commit search, blame and summaries

In Commits, enter at least two subject characters or a full-hash hex prefix of at least four.
Search covers the latest 200 commits and shows up to 50 matches. Click selects a commit;
Shift adds the visible interval. Clearing search, refreshing the same HEAD and transferring
the tool window preserve the selected range, including results beyond the usual 50 entries.
A new HEAD can remove old selections; a message asks you to search for them again.
Include current only applies to ranges ending at HEAD.

In File actions, enable blame and then Accurate blame. This ignores whitespace edits and uses
Git's heuristic for substantial blocks moved from other files. Click an annotation to open the
original file's change; Back restores the current file. A hidden source displays an unavailable
message. Arbitrary rewrites are not guaranteed to be detected; accurate blame can take longer.

For a nonempty staged or working group, choose AI change summary. The result is limited to
500 characters and uses the model in Settings → Plugins → Code, without performing Git actions.
Errors are visible and can be retried. Close the message separately from the tree; collapsing
the group keeps the summary visible. Refreshing the Git snapshot or changing working copy clears it.
The model receives a bounded patch of allowed paths without tools or a session. Hidden paths and
recognized renames from them are excluded; arbitrary public copies are not traced to their origin.
Commit groups do not have this action.

## Separate window

Detach opens the tool in its own window via Detach in the dock header. While the window
opens, the column keeps the Code skeleton with a “Detaching “Code”…” label, and the Detach
button is disabled during the transfer. Once the window is open the dock closes; pressing
the same rail icon raises the existing window without reloading it.

From the first frame the new window shows its own header — the title “Code — GrigDesk”
with minimize, maximize and close actions — and the tool skeleton, then the content with
the transferred selection. The window can be dragged by its header. Return to column
brings the tool back; a narrow main window visibly refuses and the panel stays in the window.

If the main document does not respond for more than 5 seconds, the window shows a calm
explanation with a working Close button. Closing the window normally does not reopen the
column: the next time you open the tool, it starts fresh.

## Test another branch on the main environment

1. Select the repository's main working copy and click the branch button.
2. Configure stop, build, background start and readiness commands once in Project launch commands.
   Preparation and application URL are optional. Bash runs them in this same folder.
   Start must launch a background process and exit; readiness must wait and return 0.
   Saving commands does not start the environment. The default return branch is `dev`.
3. Find a local or remote branch. The list uses known Git refs; fetch in Changes before selecting a new remote branch.
4. Choose Switch and build and confirm folder, branch and commit. The environment stops, this folder switches,
   then saved commands run, with up to 20 minutes per stage.
5. Watch stage and log. Actual branch/commit are separate from the last job. A successful readiness check offers
   Open application if a URL is configured.
6. Return to dev switches back, rebuilds and starts with the same commands.
   A configured alternative return branch appears in the button label.

Only one branch occupies the main folder; this creates no extra copy, ports or data.
For multiple repositories, only the selected one switches.
Modified, staged or untracked files, unfinished Git transitions or an active agent in the folder block launch.
Branches checked out in another working copy are unavailable.
A remote branch creates a local tracking branch; choose an existing local branch explicitly.
Failure stops later stages, potentially leaving the application stopped after a build failure.
There is no automatic rollback; fix and retry or return to dev.
Closing the dialog does not stop its job; reopening shows the result.
Switching GrigDesk itself loses connection until restart and requires user systemd availability before stopping.
An older branch may lack this management screen.

When building GrigDesk itself from source, server, desktop and command stages can run
in parallel. Progress keeps each stage's status separate; desktop installation begins
after every build track succeeds.

Before packaging the desktop app, the build automatically installs and updates its dependencies,
including build tools. If package installation fails, the installed app is preserved;
the full build log records the cause.

## Prepare and push a commit

1. Stage the required files with `+`; `−` unstages them. Check directory and partial selections first.
2. Enter a message below. Suggested messages use the staged diff and do not commit automatically.
3. Commit the prepared index. Unstaged files are not added automatically.
4. The circular remote-check arrow fetches without changing working files.
   Pull updates the current branch and files only by fast-forward, requiring a clean copy and configured upstream.
   Divergence refuses with a reason; no rebase, merge commit or automatic stash occurs. A toast confirms results.
5. Push uses no force and can publish a branch without upstream. You may close Code while it continues;
   a dismissible toast reports success/failure. Another Git command in that panel waits for completion.
6. An unpublished local HEAD supports amend and soft reset with confirmation. Check their scope and meaning first.

Reverting a tracked change restores from the index while preserving its staged portion.
Deleting a new file is separate and irreversible; group revert does not delete new files.
File history and blame are available from file actions; viewing versions does not resolve conflicts.

## Result

Changes are reviewed with explicit comparison sides. File and range selection survive snapshot refresh.

## Limits and recovery

Conflicts show our version and working file; mark resolved after repair.
Commit ranges cannot be staged/unstaged. Reload stale snapshots.
Unknown file links remain text. Without upstream, the whole-main-branch overview is unavailable.

## Related articles

[Projects](projects.md) · [Working folder](chat-workdir.md) · [Conversations](chats.md)
