# Sandboxes and test environments

This section lists environments and manages their lifecycle through the selected profile's scripts.

## Before you begin

The profile must declare preparation and removal. Its scripts create containers, schemas and working copies;
GrigDesk coordinates launch and displays results.

## What to do

1. Open Sandboxes, choose an environment or new preparation and check project/profile and number.
2. Confirm creation and follow the step and log. Closing the window does not cancel detached work.
3. Open the displayed website/API links after readiness. Expand Code and working folders for branches and paths.
4. For profile-defined extra runs, choose an action, fill arguments and review confirmation.
   The job log contains result and output tail.
5. Open removal controls. Tear down preserves uncommitted copies according to profile rules;
   the explicit including changes option passes forced removal and patch preservation to its script.

## Sandboxes in GrigDesk Qt

On Linux, connect to the local server to work with real environments.
Demo mode, including Android, changes only the sample data in app memory.

1. Open Sandboxes. Press Ctrl+F and enter a number, task title, branch or path.
   Filter by project or state. In a narrow window, select a row to see the details.
   Use Back to return to the filtered list.
2. Select Start sandbox or “+” and choose a profile. Leave the number blank for automatic
   assignment or enter a number. Confirm the request. From another section, select the job
   in the top bar to return to the current step. If the form says the range is full,
   enter an unused number for your task or free a number in the automatic range.
3. Select the site or API address to open the system browser. The adjacent button copies
   the address. In demo mode you can only copy links. “Site responding” refers to the site.
   An age marked “≈” is estimated from the last registry update.
4. Under Code and worktrees, select the editor icon next to a worktree.
   The client checks the path against the project's worktrees. If exactly one repository
   matches, the [editor](qt-editor.md) opens and warns about unsaved files before switching.
   If several repositories match, choose the right one in the editor.
   For an independent clone outside the list, copy the path from the sandbox card.
   To grant access to this folder, open the same project in [Projects](projects.md).
   Select Working copies → Add, paste the path and check it. Add the folder, select Save
   and try opening it from the sandbox again. The folder stays registered in the project.
5. Select a profile action, enter its parameters and review the confirmation.
   While the action runs, the card shows the last line of output.
   Wait for the result. If the server stayed up, success means the script exited with code 0.
   Expand Job log to see the output. If the sandbox never appeared or has been removed,
   open Recent jobs below the list. In a short window, use the history icon to the right
   of the search field. Use the arrow in its place to return to the list of sandboxes.

For a pipeline environment, select Go to pipeline next to its status. This opens the attempt
or a list filtered by task number. Select Remove sandbox at the top of the [run card](pipelines.md).
For a shared environment, only Close pipeline is available. The board icon next to Go to pipeline
opens a search by exact task number. When several trackers use that number,
select the row from the right source.

For a manual environment, select Remove sandbox below the title. Choose Keep changes
or Discard changes, then verify the number and profile before confirming. Forced removal can
permanently delete uncommitted changes. If you did not receive confirmation, refresh the list
and check the log before retrying.
If removal is blocked, read the message next to the lock. When a job is running
for the sandbox, wait for it to finish before removing the sandbox.

## Result

The log shows the actual profile action result. Successful removal releases the slot reservation without deleting branches.

## Limits and recovery

Remove pipeline environments from their task card.
For manual environments with no known profile, select one explicitly before teardown.
Recording or active runs may mark an environment busy.
Do not remove locks or retry unknown outcomes before checking the process and log.

## Related articles

[Pipelines](pipelines.md) · [Docker](docker.md) · [Presentations](showcase.md)
