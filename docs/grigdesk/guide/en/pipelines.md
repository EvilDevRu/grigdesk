# Starting and running pipelines

A pipeline runs a task along a published route. Agents, verification commands and human decisions form one attempt.
Loading keeps header space on phones and diagram space in the full layout until current attempts arrive.
Without a default tracker, the card and stage dialog show the saved ticket title
or the task number if the title is unavailable.

## Before you begin

Prepare a task, active project, available executors and published route.
If the profile requires an environment, it must be able to prepare one.
An old-layout warning requires [factory maintenance](data-and-backups.md);
an empty new run does not replace an existing attempt.

## What to do

Preparing a large [sandbox](sandboxes.md) can take more than ten minutes.
The pipeline waits for the setup script to finish without a time limit.
Check the log for progress. To interrupt setup, select **Stop pipeline** and confirm.

To resume a stopped attempt pinned to a retired factory, ask the agent to run
`pipeline runtime-rebind` with the current `identity` from `pipeline state` as `expectedMobile`.
The Go factory uses the same attempt, route and accepted results. If the run is waiting
to start, select Resume.

To end that attempt, select Close task in its card. If it has a running stand of its own,
select Tear down environment. The Go factory closes the attempt using its pinned route and keeps its history.

If a launch died before its card appeared — the engine refused or the unit exited without
recording the run — the next launch of the same task is not blocked by “the previous launch
is not confirmed yet”. Close task / Stop help only where the launch left a trace: an orphaned
reservation is released, and an open attempt in the engine ledger is closed by the standard
abandon. A task that never launched answers “not found”. The
outcome is written to the server log with the unit exit code; no server restart is needed.
GrigDesk holds a repeat launch while it cannot verify the unit state.
If [executor access](access-profiles.md) was unavailable before the engine started,
resolve the access issue and try again. GrigDesk checks that no other run has started.
The task card shows warnings alongside the launch confirmation. A tracker warning about
missing comments means the agent received the ticket without them.

1. Open the launch form and check project, route, working copies and proposed settings.
2. Confirm and open Pipelines. Choose the attempt card.
3. Follow the current stage: blue runs, green passed, yellow awaits a human, red failed.
   Open a node by click, Enter or Space.
4. At a stop, read the stage document, checks and reason.
   If the [arbiter](gates.md) is already reviewing the stop or applying a decision, wait for the result.
   An execution environment failure means a restriction is blocking the stage.
   If manual intervention is needed, fix the environment or change the executor on the Executors tab.
5. For rework, use the offered transition or Go here and check which results will be recalculated.
   Leave the explanation empty when returning to a command node.
   Updating and restarting the server keeps an open attempt on its previous engine.
   If the engine did not confirm support for automatic decisions, open [Arbiter](gates.md) for a failure
   or **Result** at a scheduled gate. Confirm **Rebind engine**. The arbiter checks whether it can continue
   on the current build. In other cases, you can ask the agent to rebind the attempt.
6. Select **Stop pipeline** at the bottom of the card and confirm. While the card shows
   **Stopping pipeline…**, wait for the response. Once you see **Pipeline stopped manually**,
   you can select **Resume**. If you see **Stop not confirmed**, refresh the card and check
   the stage. You can request another stop if the stage is still running.

“Run may be stalled” appears when the current run has produced no events for a while.
A manual stop clears the warning. When you resume, the timer starts with the new run.
If the process exits unexpectedly, the card shows the reason for the interruption.

If a run died in the middle of a stage (a tree crash, an abrupt runner abort), the next
Resume heals the orphaned execution itself: the engine proves from the process-control
records that the previous executor is gone, closes that execution honestly and continues
the attempt without a manual Go here. While the previous executor is still alive or its
death cannot be proven, the launch is refused, and the card shows
“start refused: previous run outcome unconfirmed” instead of a never-ending “running”
state. In that case wait for the old executor to finish or stop it, then press Resume again.

A short route can reach a gate or show its result immediately. The card opens
the recorded state of the same attempt.

If Git access stops publication, check whether the agent requested the executor's supported permission
and the response. A first filesystem refusal alone does not prove publication impossible.
Supported modes request access for the exact action; an actual refusal remains in the report.
For an older route that immediately hands work to a human, use Go here on publication alone with new instructions.
Accepted stages need not rerun; catalog updates do not rewrite the attempt's pinned instructions.
In SHIP, use `tracker` or `grigdesk-ctl tracker` with the task's explicit source board.
Verify and reuse existing commits and PRs rather than recreating them.

After migration, open the original card, verify documents and cursor and Resume it.
A folder change alone needs neither a new attempt nor restoration.
Resuming may call a model and closes the back option after new writes.
Executor memory support follows its own contract; temporary-data migration checks do not prove real authentication
or executor compatibility.

If the old route store `~/.factory/routes` was moved into the GrigDesk data folder,
existing attempts use their pinned revision from `factory/routes`. You can close a
stopped attempt from its card if the pinned catalog and route were moved.
If the pinned Go version still requires the old path, ask the agent to rebind the
attempt and retry closing it.

## Check that the plan can run

During diagnosis, planning and plan review, the agent receives a list of checks available
at each [route](routes.md) stage. Access to source files alone does not grant network,
Docker or [browser](browser.md) access. To test a lost connection, assign that check
to a browser stage that supports offline mode.

The agent marks the required capabilities in the plan or diagnosis. For example,
observing requests during sign-out requires the [request log](browser.md) at the
acceptance stage. If a stage lacks a marked capability, GrigDesk points to the line
before implementation. Review unmarked requirements too. If the profile checks
test data, look in the stage log for examples that cover each scenario.

For a required suite on a [custom stage](routes.md), the pipeline confirms the suite
with the project profile before any agent starts. On resume, it checks reachable stages,
including possible returns. If the check fails, compare the stage and suite in the
message with the project profile.

Each visit runs the suite again. Check the log for results. If a required suite fails
or is skipped, a positive agent response cannot close the stage. Scenarios outside the
suite still require separate evidence.

If the project profile allows server tests during an audit, GrigDesk runs the
preselected suite each time an isolated task enters the audit stage. The auditor
receives a fresh result before starting work. Check the log for details. Skipped
tests need separate evidence. A positive review cannot override a failed test.
The agent does not need general access to Docker.

## Start a task in the Qt client

1. Open a [board task](tasks.md) and select **Send to pipeline**. Check the project and route.
   To see the stages or change the route, select **Preview route** and return via **Review setup**.
2. Check the working directory, test site, project checks, target branches and possible tracker
   comments. Provide diagnostic files if required.
3. If the setup is unknown or a stage can use a browser but there is no test site, choose how
   to verify the result. Enter an existing address without credentials or query parameters,
   offer to start the site yourself, choose a command from the route, work without a running
   site or describe another method. The answer becomes a criterion for this task.
   It leaves the project startup procedure unchanged and does not create a sandbox on its own.
4. Review the acceptance criteria. The additional fields let you select a runner for this attempt.
   Select **Start task**. With automatic start off, **Add to pipeline** creates an attempt
   that you can start later.

If the task or project changed, refresh the card and review the new setup. If you did not
receive confirmation, check the queue before trying again. To change the process for future
tasks, open [Routes](routes.md).

## Pipeline counts in the Qt top bar

Four counts just to the left of the [board timer](tasks.md#timers-in-the-qt-title-bar)
cover all projects on the selected machine. On desktop, each icon and its count form
one button. The spacing matches the gaps between provider icons. A vertical line on
the right separates the counts from nearby controls even when no timer is running.
Hover over a count to see the group name. Select it to see the tasks.

- **Running** includes active runs, workspace preparation, shutdown and ongoing analysis.
- **Awaiting you** includes runs ready to start, questions and decisions such as acceptance.
- **Stopped** includes manual pauses and failures that need attention.
- **Finished** includes runs with a final result and read-only entries still in the queue.

If a stop is unconfirmed, a live attempt stays under **Running**. Once the process exits,
look under **Stopped**. In either case, check the warning in the queue and the stage in the card.

Select the pipeline icon to see all groups. Opening the queue from the top bar clears its
search and project filter. The counts update automatically and ignore those filters.
Zero means the group is empty. A dash means data is unavailable.

In a narrow window, the counts move below the group icons.
If only the pipeline icon fits, hover over it to see all counts. If the icon is hidden too,
open **Pipeline** from the sections menu.

## Following an attempt in the Qt client

Open **Pipeline** in the sections menu to see existing attempts.

1. Choose a project or search by task title or number. Tasks awaiting you come first,
   followed by stopped, running and finished tasks. Open **All statuses** below the search
   field to pick a group. The counts reflect your search and project selection.
   With no filters applied, select a group heading to collapse or expand it. The open task
   stays on screen. Search results include matches in collapsed groups.
2. Open a task. On a wide screen, select **Collapse queue** next to Refresh to hide the list.
   Use the panel icon to the left of the project to bring it back. On a phone, the arrow
   above the title returns to the list. **Task chat** opens a form with the task number and project.
3. Select a stage below the task title to read its result. A blue segment moves around
   the running stage, including sandbox setup. With animations off, the segment stays still.
   Choose **Go to current stage** or **Current** on a narrow screen to follow progress again.

   **To stop the pipeline**, select the red button with a square at the bottom of the card.
   In a narrow window, the button beside **Current** reads **Stop**.
   It stays visible as you scroll the report or read a different stage. Check the task
   number and the running stage, then confirm. Wait for **Pipeline stopped manually**.
   To continue, return to the current stage, select **Resume** and confirm.

   Each agent stage shows the runner icon and model. You see the planned model before
   the stage starts and the model used for that run afterwards. A lightning bolt means
   Fast or Ultrafast. Hover over a stage to read the full model name and speed. Use
   **Models** next to the route name to hide or show these labels. On a phone, look in **…**.

   Select **N more** or the expand button on the right to see all stages and models.
   Use **Returns** on the full diagram to see return paths. On a phone, swipe through
   the stages or open **All stages** to see a list with statuses and runners.
4. At acceptance, review the report, checks and files. Select a file in the report or open
   **Changes**. Select **Tree** above the files to group them by repository and folder.
   Select a folder to collapse or expand it. Its count includes all changed files in subfolders.
   Select **List** to see full paths again. The app remembers your choice on this device.

   Select a file to compare lines. On a phone, use the back arrow above the comparison to return
   to the files. On the **Result** tab, **In progress** above the report shows up to three recent
   actions. Hover over a shortened line to read it, or select **Log** next to the
   heading to see recent events and full action descriptions. When timing data
   is available, **Stage time** includes the current run. Waiting time is shown separately.
   Check durations and stage outcomes use the same format, for example “48s”.
   In **Result**, select and copy report text or open a link in your browser.
   A tinted background and underline mark the selected tab. The number beside **Changes**
   shows how many files changed.
5. To change the runner, select **Runners** on the right below the diagram. On a narrow
   screen, look for the sliders icon. If a check or a gate is selected, pick an agent stage
   from the list. You can also configure a stage that has never run.

The queue refreshes automatically and keeps your place. Changing a filter or the sort
order takes you back to the top. You can keep reading the open log or file comparison
as the same attempt moves to another stage. The log keeps the event you are reading
in place while it is among the 12 most recent events. The file list keeps your place even if
you have scrolled past the selected file.

A task created without starting it offers **Start**
once preparation is complete. Stopping and resuming require confirmation. Archived attempts
are read-only. See [Human decisions and stops](gates.md) for acceptance and failure analysis.

## Close a pipeline or remove a sandbox in Qt

Open the run in Pipeline and select **…** at the top right of the card.
To find a completed run, choose **Finished** in the status list.

After you return to a stage or recover a run, the attempt stays open. If you stopped
the run manually, find it under **Stopped**. You can close it without restarting it.

- **Close pipeline** archives the run. A shared environment and the project's branches
  stay in place. If the task used an isolated working copy without a sandbox, empty
  task branches may be deleted.
- **Remove sandbox** removes the task's own sandbox and working copy and closes the
  pipeline. Save any changes you need first. Branches with commits are kept.

If the run is active, confirm Stop first. Wait for it to stop and select the action
in **…** again. Check the project, task number, attempt and sandbox address if shown.
Confirm the action. A spinner replaces **…**. The bottom bar shows **Removing sandbox…**
and a progress indicator. The **Sandbox** stage lights up if present. This also applies to a
completed run. Opening the sandbox and removing it again are disabled while you wait.
The archived run disappears from the queue. You cannot resume this attempt.
The task status in the tracker stays the same.

If the card changes, open the confirmation again. If removal fails, check the sandbox
and log before retrying. Remove manual environments in [Sandboxes](sandboxes.md).

## Creation without automatic start

To assign executors per node before work begins, turn off "Automatically start the
pipeline on creation" in [settings](settings.md) (Automation → Launch). The "to
pipeline" button then creates the pipeline without running any node, including scouting:

1. Confirm the launch in the task card. "Created, awaiting start" means the attempt
   exists; while the stand provisions, the card shows "creating".
2. Open Pipeline: the card is "awaiting start", the route graph is visible, no node
   has run yet. The stand and slot stay reserved until start.
3. Open the nodes and assign runners, models and effort on the **Runners** tab.
   Choices save immediately and apply from the first node after start.
4. Press "▶ start run" on the card and confirm. The pipeline runs scouting and
   follows the route with the assigned parameters.

If scouting pauses with a question, open the SCOUT node, save your answer, and select Resume.
Once scouting succeeds, Resume uses the saved result.

When an executor supply incompatibility is confirmed, Resume rebinds once to the
current GrigDesk runtime and preserves the attempt's progress. Ordinary executor
unavailability keeps the existing runtime pin.

On macOS, pending cleanup after Stop blocks gate decisions, stage changes, and
closing the attempt. Finish cleaning up the worktree first.
Stop waits for confirmation that both the orchestrator and the stage executor have exited.
If scouting has an open channel left by a previous runtime, finish cleanup before saving the SCOUT answer.

The toggle affects only the manual launch from the task card: Telegram rule
auto-launches and bulk start work as before. The enabled toggle (default) keeps the
ordinary immediate launch.

After a confirmed stop of a stage that reads code and writes only pipeline documents,
Resume retries that stage from the current cursor. You can save a future stage’s settings while another stage is running.

## Stage executor, model and effort

The editor is available when the runtime pinned to the attempt supports stage settings.
When a stopped attempt is rebound to Go, resuming uses the previously saved
settings for that stage.

On Linux, the stop card shows why the control channel failed to open. If GrigDesk confirms
that the bridge exited before the runner started, fix the profile and select Resume. The same
attempt retries the node. If channel cleanup remains unconfirmed, check the launch log.
The node stops advancing if its stand control channel fails to close.
The launch log shows the profile hook error.

In an open run, select an agent stage and open **Runners**. You can also click the runner
name in the stage details under **Result**. Completed runs and archived runs are read-only.

1. Under **Next run of this stage**, select a runner to load its models and defaults.
2. Choose **Model**, **Effort** and, when available, **Speed**. Select **Inherit** to
   restore the project setting for one field at a time. Hover over the label to see
   where the value comes from.
3. Compatible choices save immediately. Once the save is confirmed, you can edit the
   next field on the same stage while the diagram refreshes in the background.
   If a combination is unavailable, adjust the indicated field. The last saved
   settings remain in effect until then.

If models fail to load, the saved runner stays visible. Select ↻ on the **Runners**
tab to retry or choose another runner.

[MiniMax Code](minimax.md) uses bubblewrap on a Linux server or Docker Desktop with the
`grigdesk-minimax:1` image on macOS and Windows. Use a supported `mcode` version and
sign in to your subscription account. Commands run without network access. M4 and
M3.1-Flash support effort selection. M3 runs without an effort setting. After the task
has been sent, it will not be retried automatically on a fallback executor.
[Qwen](qwen.md) lists effort levels for the selected model and connection. Unset uses the
service default. `none` disables reasoning.
GLM loads models and effort levels from the Harness
selected for the attempt. A `default` profile setting selects the newest base model in that catalog.
When the profile names a family (`FAMILY`) without an exact ID, the node dialog shows the exact
catalog ID that the launch will use. **Inherit** returns the same resolution.
Codex and Claude support a separate speed choice.
Standard disables acceleration. Fast and Ultrafast require a confirmed exact model ID and can
increase limit or credit usage. Aliases remain available for the model and effort settings.
When no speed is set anywhere, a Codex stage launches with an explicit standard speed and does not
read `service_tier` from the personal config.toml.
For Codex, you can select these speeds before the working directory is ready if the CLI
already advertises them for the model. The pipeline checks them again in the stage's working directory.
You may open another stage while saving continues. The pipeline notification then
identifies the original task and stage.

Settings apply only to that stage of this run. Resume a stopped run normally.
Before the first launch, the diagram shows the selected model or model family and speed.
Once the stage starts, it shows the settings used for that launch. The bolt disappears if
the engine falls back to standard speed or does not report a speed.
Profiles, other stages and new runs retain their settings.
During execution, new choices apply to the next launch. Restart with these settings asks to stop the current launch
and creates a new one, including for an effort-only change.
A speed-only restart also creates a new epoch. Requested speed shows the mode sent to the
CLI for the current launch. An unavailable inherited mode falls back to standard on the same
model and shows a warning. If an explicit mode loses support, that candidate stops before
launch and any allowed fallback uses its own policy.
If a restart stops the current process and the new launch is refused because of its speed,
correct the speed and resume the same run.
The next-launch summary updates after a successful save. **Running now** shows the current settings.
Confirmed choices survive reload. After restart, an open dialog follows the new launch and preserves unsaved input
so you can apply subsequent settings there.

Catalog changes preserve drafts and show the reason. Reload, check the selection and use
**Retry save**. If you reopen the node while saving and the response is lost,
the button repeats the same request. If restart was accepted but process startup failed, the message distinguishes
saved settings from startup failure. While the selected executor catalog is unavailable, fields and application
are blocked; the saved local model, effort and speed remain visible without another executor's models being substituted.
An unavailable project default does not block opening a confirmed override using another executor.
The editor opens when the pinned engine supports saving settings and restarting from the card.
The Go factory in the Linux x64 and macOS Apple Silicon packages supports both actions.
Go stage speed settings are available on Linux x64. Settings saved
during a launch take effect the next time that stage runs.
The speed field is hidden if the engine only supports model and effort settings. History
remains available when the editor is unavailable. The provider sets account eligibility.

## Result

Cards and documents show actual progress and verification. An agent finishing is not acceptance or delivery.
In loop routes, a lead assigns work and independently checks results.
The card shows the current round from the attempt's history. It shows task preparation
before the first handoff and keeps the confirmed round number after a manual return.
On Linux, an isolated Codex stage with workspace write access submits its result through
its own run queue. Command stages receive the artifact directory for the current attempt.
Isolated worktrees and environments are prepared at attempt start and retained between rounds.
Human gate feedback returns to the lead; publication follows acceptance and route-defined delivery.
Required final verification commands must succeed before acceptance.

## Limits and recovery

The Activity tab shows why a GLM stage status call was rejected when the reason is
recognized. A successful verdict submission queues the result. The pipeline applies
it after the executor exits normally.

Writes to the agent's event or error log reset the idle timer. If the node's class has
a total runtime limit, it applies from launch. When a timeout stops the run, the card
shows how long the agent was idle or which total limit was reached. A human decides
how to proceed.

An isolated test environment has none of the main installation's projects or profiles.
If no pipeline-capable projects are available, prepare a separate test project, profile and published route first.
Then return using Go here with an explanation; retrying without preparation repeats the refusal.
If CLI preparation failed before attempt creation, the message identifies executor, copy and reason.
Fix that installation/settings and relaunch the same task without restarting GrigDesk,
but only once it is confirmed the engine received no launch and created no run artifacts.
Once handed to the engine, wait for the attempt and Resume it normally.

On macOS, a profile with a control channel must declare a compatible interface.
A shared environment also declares its recovery mode. The error identifies the
missing interface or mode. If stop cleanup is still pending, resolve the reported
issue and use Stop again on the same attempt.

On Linux and in an isolated worktree on Apple Silicon, Resume can finish restoring temporary files
after an interruption. After a confirmed Stop and cleanup, Resume starts at INSTRUMENT. If the task
reports a conflict, review the changes in the checkout. If an abrupt interruption leaves
the stage outcome unconfirmed, use Go here on the INSTRUMENT stage.

After a write failure, Resume can restore a verified result without rerunning the agent.
If it requires a human decision, open the indicated node: its question/comment remain and Resume does not answer for you.
Use Go here to rerun a stage. A route's readiness check may repair its own services within a limited budget
and retry acceptance. Repeated clicks do not replenish that budget. Old attempts retain their route until explicitly changed.

Executor access is pinned before launch. Pauses and server restarts do not permit switching accounts mid-attempt,
including fallback executors. If you select a new executor for a future stage run while an attempt is
running, GrigDesk saves the current stage result and resumes the same attempt with the required access
when it reaches the selected stage. If preparation fails, the card shows the reason. Resolve it and
select Resume. A manual Stop cancels the pending automatic resume. For an attempt pinned to an older
engine, pause, select the stage executor and resume. After completion, profile switching is available again.
A saved diagram without a live process does not prove execution.
Reaching the round ceiling or making no progress requires a decision. Task environments may be available only during a stop.

## Control through an agent

Ask the agent to perform the required action. It uses pipeline through your running GrigDesk;
a web development server is not required. pipeline list shows attempts, status shows details,
state reads the current attempt identity, graph reads the workflow, and doc reads a stage document.

For a launch, the agent reads `pipeline source <board>` and
`pipeline launch-options <task> <profile> <source>`, presents the selected route, and sends the
agreed JSON to `pipeline launch <task>`. Both source and route are explicit.

In a chat started with **Discuss with agent**, ask the agent to send the task with the agreed
criteria. The agent gets `source` and `expectedTask` from the task context, `expectedLaunch`
from launch-options and `expectedCatalogHash` from `options.catalogHash`.
The agreed criteria go in `acceptanceCriteria`. The server retrieves the original title,
description and link. If automatic start is off, the attempt waits for you to start it manually.

Stop, resume, return and gate commands use the identity that was read before the decision.
Before the main cursor exists, `pipeline prelude-state <task>` provides expectedPrelude for
stop/resume; this also resumes the same attempt after a bootstrap answer.
If state changes, the command fails and the agent reports the current state before another action.
runner-options provides the model and effort catalog. runner-set either saves the next-run
selection or explicitly restarts the stage with the selected parameters.

The arbiter has separate commands for reading, discussion, question answers, diagnosis,
applying a proposal and retrying a committed decision's resume. Discussion and diagnosis
do not authorize a workflow transition. Gate decisions and applying proposals require
the person's explicit instruction.

`pipeline wait <task> <attempt> [timeoutMs] [intervalMs]` observes one attempt.
Its result distinguishes a terminal outcome, human input, a manual stop and a timeout.
An attempt closed before the main cursor exists also returns its trusted terminal outcome.
If a decision is saved but resume fails, exit code 3 keeps the result in stdout:
retry only resume. Check state before repeating an operation after a connection failure.

For a Qwen stop, the stage journal shows the underlying failure when available. Check that reason before retrying
the stage; a successful later run clears the previous error.

## Check a run after switching installations

Check the project profile in a separate installation. Open an existing task at its
approval gate, close the task panel, and reopen it. Check the stage and journal, record
the decision, and continue. The journal should show one result for the completed check.
Once the route finishes, its card shows that it is done.

To check DeepSeek, MiniMax Code or Qwen on a Linux build with the Go engine, choose a stage that
allows [browser access](browser.md). The stage can use `grigdesk_browser` even with
the client closed. Opening the first page starts Chromium on the server.
Select the task number in the Qt Agent browser panel to view the page.

On Linux, a GLM stage with human interaction enabled shows its question in the stage
window with a waiting status. Answer or skip the question to continue the current turn.
The stage can also request approval of a native Harness plan. Stop cancels the wait.
A `workspace-write` stage on Linux can receive additional writable folders from the host by stage key.
If the host grants a project MCP server to that stage, its window asks for permission to start it and for each call.

If the host enables scheduling for a GLM stage, the agent can schedule work within
that stage. Waiting without log writes counts as idle time. **Stop** cancels the timer and
any work in progress. A retry has its own schedule.

## Using Codex with multiple repositories

When a stage can edit files in an isolated sandbox, Codex can work in all checkouts
assigned to this attempt. The first checkout remains the working directory.
The profile can request a separate output folder for a document. The instructions
include its path. GrigDesk saves the document after validation. Each retry gets
a new folder. A previous draft cannot complete the stage on its own.
If validation fails, open Result and review the findings from the current run.

## Related articles

[Qwen](qwen.md) · [Tasks](tasks.md) · [Gates](gates.md) · [Routes](routes.md) · [Environments](sandboxes.md) · [Backups](data-and-backups.md)
