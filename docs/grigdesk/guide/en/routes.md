# Route editor

The editor prepares routes for future launches. A draft and published version are different states.

Rebasing changes and confirming publication open in a dialog over the editor. Its
actions are in the footer.

## Before you begin

Choose a project and route. Editing needs profile-settings access and an understanding of stage inputs and outputs.
Published routes and drafts normally live with the factory in the shared data folder.
Route scripts remain in the selected profile; explicitly configured external paths are preserved.

## What to do

1. Open Routes, find a project by name or ID in the picker with project icons,
   then create or open a draft.
2. Click Add stage or click an empty area of the graph. Choose one of the three
   labelled icons, enter what the stage does and turn on return if needed.
3. Select a stage to refine its name, instruction, permissions and response to a problem.
4. Click Publish. Fix any issues the editor reports and try again.
5. Review the summary, optionally describe what changed, then confirm publication.

## Visual editor

An agent receives an instruction, a project command comes from the project settings,
and a human decision displays a question. Start from a sample copies an instruction
for the agent. The selected stage is the default return target when using Add stage.
On the graph, the nearest stage to the left is the default. If insertion fails, the
dialog keeps your text. Autosaving the current draft also keeps the dialog open and
preserves your text. The initial name comes from the first line of the work, up to
80 characters, or from the command's name. If the first line is blank, the type name
is used. Escape closes the dialog. Insert in a route's stage list adds a blank agent.
In initial reconnaissance, Insert lets you choose the type of an empty stage.

The name and text apply when you leave the field or press Ctrl+Enter. Command,
permissions and failure choices apply immediately. Open full instruction shows all
instruction blocks for an agent, including in initial reconnaissance. The permission
preset reflects filesystem and browser access. Changing permissions keeps the timeout
and budget classes, except that selecting the test environment sets its timeout.
When leaving the test environment, the services context is kept if an instruction
block uses it in a condition. The loop defines failure transitions for its lead and worker.
Details shows outcome transitions and
the model from project settings. Custom permissions and transitions are marked as
configured in JSON. Ctrl+S saves applied changes.

Wide panels show the graph and stage list next to the inspector. Narrow panels switch
between Catalog, Route and Properties. The plus in the catalog header creates a draft.
The plus next to the project picker opens project creation. The project picker and
import target selector list active projects.

Dragging a node changes its position. Use the stage list to change execution order.
Escape cancels a drag. To connect stages, drag an outcome from below the graph onto a different node or
use Connections. Auto-arrange restores the automatic layout. The original draft retains
its coordinates. A new copy of a published catalog starts with automatic layout.

## Publishing and history

Check shows issues ahead of time. Publishing is available once the selected draft
has loaded. In the summary, a plus marks additions, a minus
marks removals, and a pencil marks edits. Show details opens the field comparison.
If the response is lost after confirmation, click Check result. In Past versions, view or
compare published versions or create a draft from one. Restore this version shows its hash
in the confirmation and selects that catalog for future runs.
Available comments come from receipts received in the current client session.

When a newer catalog is available, Move my changes opens the rebase dialog. More
contains JSON mode, export and import, and Set the editor as the source for a file-based
source. Apply JSON edits before changing the source.

Full manual verification of graph gestures and recovery after a lost network response
are separate checks. Automated tests cover loss of the response.

## From the terminal

The release includes `routes` as a native Go binary. To build it from sources, run
`bash tools/build-go-utilities.sh "$PWD/bin/utilities"`. Use `--help`, `--version`,
and `--license` for local information.
The server package includes the CLI in its generation's bin directory. For a manual ELF
installation, place the new executable in the selected installation's bin directory.

`bin/utilities/routes` returns JSON through the same server. Start with `editor <profile>`.
If necessary, explicitly call `source <profile> --mode editor --yes` using the values read for
`--expected-source-revision` and `--expected-catalog-hash` (none means no catalog).
Use `new <profile> --from empty`, save `show <profile> --draft <id>` as JSON, edit all five
content fields, then run `apply <profile> --draft <id> --file document.json --expected-revision <N>`.
Apply replaces the full content and removes omitted routes. N belongs to the snapshot read
before editing and is never replaced by a newer GET revision.

Run `validate <profile> --draft <id> --expected-revision <new-revision>` and inspect issues/severity:
exit 0 only means a report was received. Read editor again, compare expectations and call publish
with --draft, --expected-revision, --expected-source-revision, --expected-catalog-hash and --yes.
Use `rollback <profile> --hash <hash>` with the source/current expectations and --yes to roll back.
Before publication stderr prints an operationId. After a lost response, read
`publications <profile> <operationId>` instead of blindly repeating the write. Compare versions on conflicts.

In the trial Go build, `routes` exits with code 5 when a write receives an HTTP redirect.
If the command printed an `operationId`, use `publications` to check its receipt.

`profile-config get <profile>` reads metadata;
`profile-config set <profile> --file profile.sh --set PROFILE_LOOP_MAX_ROUNDS=40`
changes an allowed value using its read from value. It does not create profiles.
The full technical reference is `docs/grigdesk/pipeline/routes-cli.md` in the source repository.
The live CLI workflow after restarting the server still needs manual acceptance.

In a route definition, `stand_env` can pass settings such as `{"SEED_MODE": "light"}`
to the profile's `up.sh` when it provisions a new isolated stand. The profile owner
lists each permitted name in `stand_env_allow` in `graph.json`. Undeclared names stop
preparation before `up.sh` runs. Published route definitions expose these values.
Keep secrets out of this field. Resuming an attempt
uses the stand already prepared for it.

## Result

New attempts use the published catalog. Saving a draft alone does not change a run.

## Limits and recovery

An agent node's timeout class sets its idle limit and any total runtime limit configured
on the server. A node with no class uses `standard`.

Publishing does not overwrite a running attempt's pinned route.
A deleted project leaves an unsaved draft readable but impossible to save through the server.
Do not bypass version conflicts with blind repeated writes.
For old factory migration, follow [maintenance guidance](data-and-backups.md).
Republishing or editing an old routesDir does not replace migration; pinned versions and attempt history remain.

## Related articles

[Projects](projects.md) · [Pipelines](pipelines.md) · [Gates](gates.md) · [Backups](data-and-backups.md)
