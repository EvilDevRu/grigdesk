# Tasks and agent discussions

Open a board task. Choose **Discuss with agent** to clarify the work or complete it in chat.
Choose **Send to pipeline** when the task is ready.

## Before you begin

Enable the required external drivers in board settings. Pipelines need an active project and profile.
The tracker-driver dialog has a catalog on the left, a fixed height, a scrolling form and bottom actions.
On narrow screens, driver selection moves above the form. Initial loading keeps their layout;
saving becomes available after loading.
Apply saves and keeps the dialog open; Save saves and closes after success.
Both preserve input on failure. Driver actions use ordinary outlined buttons, with a red Delete last.
Choose a driver and confirm its name before deletion. Portal credentials, data and tasks remain intact.
Deleting the default board selects the first remaining enabled one; without one, a connection banner appears.
Cancel preserves input. If the outcome is unknown, use Recheck in settings; saving stays unavailable until resolved.

Add tracker opens driver selection directly: choose source, version and confirm installation.
Update, another version, available rollback and recovery of manual changes are in the installed driver's settings.
Done and Back to settings return from the operation. Loading reserves source-card or version-field space;
expanded manual version input stays visible.
Enable adds a driver to the shared task list. Set as default also enables it.
Apply or Save persists the choice; the current default's button is disabled.
To add a logo, select a tracker and click Upload logo under Board connection. Choose a PNG,
JPEG, WebP, or SVG up to 5 MiB and check the preview. Click Apply or Save to show it for the
board and in the chat task picker. Reset logo restores the board’s default icon.
Enabled and Default chips show saved settings, not merely the selected catalog row.

Paste the whole API token, including any `=` characters. Remove surrounding whitespace, line breaks,
quotes and the `Bearer ` prefix before Test connection. The tracker verifies the token;
successful testing does not save credentials. Empty secret input keeps the previous secret.
The test explanation refers to current form input.

Choose a task on the board to open its card in the workspace.
Before switching to another task, save your changes and check the board.
If the task already has a [pipeline](pipelines.md), select the pipeline status button
to open Pipelines. The card stays open if navigation fails.

## What to do

1. Create or open a task. Describe current behaviour, expected outcome, a reproducible example and constraints.
2. Set the project and attach materials. Separate independent outcomes into clear points.
3. In Overview, choose **Discuss with agent** or **Send to pipeline**. To launch, check the project,
   route and conditions. No preliminary assessment is required.
4. Star tasks and enable Favourites for quick filtering. The Shelf keeps a separate working set.
   Check the tracker status and pipeline attempt status separately.

In New task, choose an enabled external board supporting creation. An available default is preselected;
otherwise choose explicitly. GrigTasks is selected manually without changing the machine's default board.
GrigDesk has no built-in board. Without connections, use the tracker setup banner.
Project lists come from the selected board when supported. GrigTasks requires a project;
B24 can create without a group. Changing boards keeps title and description but clears the project selection.

All enabled sources share one feed. A row's chip identifies its driver; filters select sources.
A failed source keeps previously loaded rows marked unavailable while other drivers keep working.
`tracker boards` lists enabled boards and `--board <id>` targets a command.
Search, Favourites and New appear above the list. Use Filters to change the sort order,
select sources and projects, or reset the filters. Switch roles at the top of the board.
Assignments counts tasks you assigned to other people. Self-assigned tasks appear under My tasks
according to the tracker's rules. Unassigned tasks remain in the tracker project.
Phones use tabs or horizontal swipes. The wide-screen loading summary does not duplicate My tasks.

Old `grigdesk:<id>` links show Task not found and never open an external task with the same number.
Close that card and choose the current external task.

For a transient network failure, the Discript CRM driver retries the failed board request once
within the current refresh.
Reading resumes automatically after recovery. Use Retry on the board, in the timer panel or
in the card's error message for a manual refresh. You can refresh the board manually
even while a background check is in progress.
Background refresh can reuse a board snapshot for up to 20 seconds. A manual refresh
or a confirmed action requests fresh data.

When tasks appear above the one you are reading, the list and each Kanban column keep
your place as long as the top visible task stays in that view. At the top of the list,
you see new tasks as they arrive. When you return to the board, the list shows the
same task as soon as its tracker responds. If another tracker adds the **Other**
column, scroll the Kanban board to the right. If you scroll up in a discussion, you can
keep reading earlier replies as new comments arrive at the bottom.

An open card keeps its description, comments, tags and subtasks. If comments fail to load,
retry the read. Your draft survives a retry. When the connection
has not been confirmed, task changes wait for a new check. If an action's outcome is unknown,
the interface reads the current state and keeps the warning. This readback does not prove that
a particular command was delivered: check whether it already happened before sending it again.
Writes are never retried automatically.

Last received data lives only in the current document's memory for the same session and machine.
Reloading offline cannot restore it. Changing account, machine or credentials, or confirmed
revocation of access, clears previous server data.

## Board in GrigDesk Qt

Open Board in the [Qt client](installation.md#grigdesk-qt-client).
The client uses the boards enabled on the selected server. Demo mode lets you
try actions until the app closes.

1. Pick a role. All roles shows each task once. Open More for Co-assignee
   and Observer. Delegated is also under More on narrow screens.
   The counts beside the roles reflect your current search and filters.
   In a narrow window, roles move below the search field. If the names and counts do not
   fit together, only the names are shown.
2. Select the source icons and choose your boards. The same number on different
   boards refers to different tasks. Search for a number, key or words.
   For an exact task number, type `#` before the number, for example `#123`.
   On a computer press Ctrl+F to focus search.
   If there are no results, select Reset filters. In a short window, the button
   appears next to the message and is labeled Reset.
3. Open Filters to choose a project, status and sort order, or show favorites,
   new tasks and overdue tasks. Switching between List and Kanban keeps the same
   selection. On a phone tap a column heading or swipe to change columns.
4. Select a task. Its details appear on the right or fill a narrow screen.
   Press Esc or go back to close the task. Use Overview for the timer, checklist
   and shelf. Open Comments if the tracker supports them. Participants can see posted
   comments. Your conversation with the agent stays in chat.
5. To change a status, use a task action and confirm it. Available actions depend
   on the driver. Kanban groups tasks automatically and keeps the original status
   labels. Unmapped statuses appear in Other.
6. Select New task or +. Check the source and select a project if required.
   Pick the project again after changing the source. Enter a title and select Create.

When a connection drops, the last loaded list remains available with a timestamp.
Open Sources and retry the affected board. If you did not receive confirmation
of a change, check the task before sending it again.

### Discuss or complete a task in chat

1. Select **Discuss with agent** in Overview. A new [chat](chats.md) opens. Check the project,
   folder, model and permissions. If several projects are available and the server has
   no default, choose one in the chat header before starting work. You can discuss
   the task without a project.
2. Send your first message. For example, “Let's discuss how to keep filters on a phone”
   or “Implement the agreed change here”. The selected model receives the task details
   with your message. GrigDesk does not post it as a tracker comment.
3. To pass on the work, ask “Send this to the pipeline with the changes we agreed on”.
   The agent passes the agreed acceptance criteria and task reference. The server reads
   the original title and description from the tracker. No separate save step is needed.
   The pipeline does not receive the full conversation.

Select the number in the chat header to return to the original task. Reopen the conversation
from the chat list to continue. Choosing **Discuss with agent** again creates a new chat.

### Preview a route from a task

Select **Send to pipeline** in Overview on an open task with a numeric ID. The launch form
uses the original task and the project route. No discussion is required. To include agreements
from another chat, ask the agent to pass them on from that chat or enter them as acceptance criteria.

Check the project and conditions. To switch routes or inspect the diagram, select **Preview route**,
choose a route and select **Review setup**. Confirm with **Start task** or **Add to pipeline**
when automatic start is off.

If the project has no routes yet, select **Open routes**. In the empty catalog or above the
suggested diagram, select [**New route**](routes.md) and describe your process. After publication,
Qt returns to the preview for this task. You confirm the launch separately.

An active attempt offers **Open pipeline**. If Qt cannot load the route details, select
**Retry** in the Pipeline section. Qt checks the setup again and still asks you to confirm
before starting the task. If launch is unavailable, check your connection and the project routes.

Before [starting a task](pipelines.md), you can ask Qt to suggest your choice for similar tasks.
The preference applies in this window to the same tracker account, task group, project, catalog
version and default route. Changing machines or closing the window clears the choice.
You still confirm each launch.

### Timer and pipeline indicators

In List and Kanban, a clock shows how long the task timer has been running.
The seconds update in place. Pausing the timer hides the clock on that task.

A task can stay “In progress” while its timer is stopped. In Overview, “Time logged”
shows the time the tracker has already recorded for the task. Select **Start timer**
to begin tracking. “Session” shows the time since the last start.

In Overview, you can keep reading the description while the timer and pipeline stage
update. The buttons stay in place. Changes to the task are temporarily unavailable
while Qt checks the tracker data. If the connection drops, select the **Retry** arrow
next to the warning at the bottom of the card to reload the task.

The [pipeline](pipelines.md) icon shows the current stage or a status such as
“Awaiting you” or “Stopped”. Hover over the indicator or open Overview for details.
The tracker status still determines the Kanban column. The indicator appears only
for open runs that the server can match to a task on this board.

### Show the result to users

Open a completed task and select **Create presentation**. This action requires
a working board connection and the Presentations section enabled. Check the task
text, pick an environment and [prepare the script](showcase.md). The task stays completed.

### Timers in the Qt title bar

Running timers appear in every section. If GrigDesk opens in Chats or Projects,
you can check the elapsed time there without opening the board first.

When one timer is running, the title bar shows the task number or key and the elapsed
session time. Hover to see the task title and source. Select the number to open the task.
To pause without leaving a chat, select the pause icon next to the time. Once the tracker
confirms the pause, the play icon ▶ replaces the pause icon for six seconds. Select it to
resume tracking. Later you can restart the timer from the task. With no timers running,
the indicator disappears.

If several timers are running, select the number next to the clock. The board opens
the Tracking time list across all sources. Pause an individual task from its row. Select × on the filter
to restore your previous search, sources and List or Kanban view. On a narrow screen,
only the clock icon may fit in the title bar.

If some data is unavailable, select Check timers and refresh the board.
You can pause from the title bar only when exactly one running timer is confirmed.
If the connection drops, the pause button stays disabled until the client checks the timers again.

## Create through an agent or tracker

Ask an agent to create a task in the named tracker with a title, description, project and materials.
It uses terminal command `tracker`, not a separate MCP tool or a web environment.
The command contacts the GrigDesk server holding the connection.

1. Use `tracker boards` to identify the intended board by name, state and default marker.
2. Pass its ID with `--board`; changing the default is unnecessary for one task.
   Without the flag, commands use the current default.
3. Send task JSON on stdin to `create`. Add the chosen project's `groupId` when required.
   Do not invent a project or assignee.

For example, if Discript CRM is listed as `grigdesk-b24-discript`:

```bash
tracker --board grigdesk-b24-discript create <<'JSON'
{"title":"Short title","description":"Problem, example and expected outcome","priority":1}
JSON
```

After success, the agent reports the task number or link. Read it from the same board:
`tracker --board grigdesk-b24-discript task <number>`.
If creation's outcome is unknown, check whether the task exists before retrying to avoid duplicates.
No separate login or preventive session check is required; the command reports refusal.
Asking whether creation is possible does not authorize a test record.
Board status and read access do not prove write access; only creation's response confirms it.
Attachments require driver support; the agent reports screenshots it could not attach.

Installed agents receive the CLI through their installation's PATH. Restore a missing distribution rather than
substituting another tracker. From source, `bin/utilities/ctl tracker` accepts the same arguments,
using the binary or falling back to source when absent.

## Result

You have a conversation in the chat list or a confirmed [pipeline](pipelines.md) attempt.
Opening a discussion or launch form alone never starts a pipeline.

## Limits and recovery

Commands without a target use the default external board. Removing or disabling it selects the first remaining
enabled board. Older clients without a target continue to use that default.
A discussion or launch from a task card includes the source and task number. If the account
changes or the connection fails, restore access to the original board. GrigDesk never switches
to a matching number under a different owner. Two pipelines for the same number cannot run
simultaneously, even across boards.

GrigDesk reads the task again for each regular message. If the description changes before
handoff, review the changes and agree on the criteria again. If the launch response is lost,
check the queue first. New launches ignore old assessments.

The CLI supports `tracker launch-options <id>` and `tracker launch <id>` with `--board <driverId>`.
Choose the profile and route from launch-options. Launch reads JSON from stdin.
See [Pipelines](pipelines.md) for handoff commands.
A link or implementation alone does not establish acceptance. Restore failed tracker access.
Never repeat creation after an unknown response before checking for the task.

The model receives up to 12,000 description characters and the last 15 available comments,
up to 1,500 characters each, excluding system messages. Attached files are listed by name.
Attach files in chat if their contents need review. A launch accepts up to 100 criteria
of 2,000 characters each, including the verification method.

## Related articles

[Inbox](incoming.md) · [Pipelines](pipelines.md) · [Gates](gates.md)
