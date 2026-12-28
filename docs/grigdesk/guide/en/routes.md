# Routes

A route describes how to handle tasks in a project. Pipeline shows an individual task in progress.
Open a [task on the board](tasks.md) to review its suggested route or start the task.

## Routes in GrigDesk Qt

By default, Pipeline and Routes sit together below the divider after Projects.
Choose a project in the header. Search matches route names and IDs.
A circle represents an agent, a diamond marks a project command, and a double circle
marks a decision for you. Select a stage to see its purpose, permissions and transitions.
Select a linked outcome to follow it. **Returns** shows all backward transitions.
On narrow screens the stages appear in a list. Open stage details with the information
button to see every outcome, including stops, completion and steps to repeat.

The project environment shows where work happens and how to check the result.
A library can run tests without a site. A web project can use its own startup process.
You can view and create routes without Docker. The project determines runtime requirements.

### Create or edit a route

1. Select **New route** or describe a change below the diagram. For example, “Reproduce
   the bug, check the cause with me, then fix it and run the project tests. I’ll commit it myself.”
2. Review the project, model and access mode. You can discuss the idea in read-only mode.
   The agent needs write access to save a draft. Select **Prepare draft**.
   Answer any questions in the editor or open the route chat.
   If your project stores routes in profile files, review and approve the file edits separately.
3. Review the draft diagram. **Refine with agent** returns to the project conversation.
   If you leave the section, use **Open draft** to return to the changes.
4. Select **Review changes**. Check all affected routes, shared stages and warnings.
   **Save route** or **Save catalog** publishes the entire validated version.
   Existing attempts keep their pinned route.

If another window changed the version, refresh and review it again. If you lost the response,
select **Check publication** to read the result of the original operation.
Older servers support browsing published routes. Demo mode offers built-in examples
without contacting an agent.

## Editor in the main application

Open Routes and select a project. The catalog shows published routes and the initial
Scout flow. Select a stage in the graph or list to read its instructions, permissions,
and transitions. The JSON tab displays the authoring snapshot and lets you copy it.
Simulation evaluates transitions using the outcomes you select. Prompt preview renders
an instruction with the synthetic context you provide.

### Change a route

1. In Route chat, choose a provider, model, and effort level if the model offers one.
   Each profile has its own conversation.
2. Describe the change. For example, “Add a review stage after TESTS in the feature route.
   On findings, return to implementation. On success, keep the original next step.”
   Answer any questions about the route or transitions.
3. The agent checks the source, prepares a draft, and reports validation results.
   Open Unpublished changes to inspect the draft. The summary shows additions, removals,
   and edits to routes, stages, and transitions.
4. Select Save to validate and publish the draft in one action. If validation reports
   errors, open the affected field from the chat and ask the agent to fix it. If the
   response was interrupted, select Check result to retrieve the publication receipt.

In `editor` mode the agent edits the authoring document with `routes`. In `profile-script`
mode it edits and checks the profile files, then loads the tested catalog into a draft.
For example, “Add a project check after TESTS” calls for checking the allowed commands
and preserving the previous successful transition.

To restore an earlier route, ask the agent to restore the previous publication. It reads
that revision and prepares a draft. Review the summary and select Save. New attempts use
that publication, and existing attempts continue with their pinned revisions.

## From the terminal

`routes editor`, `routes list`, `routes show`, `routes new`, `routes apply`, and
`routes validate` work with the same catalog. `routes revisions` and `routes catalog --hash`
read earlier revisions. To build the Go utility from source, run
`bash tools/build-go-utilities.sh "$PWD/bin/utilities"`. Run `routes --help` for command
arguments. Revision checks and publication receipts are documented in
`docs/grigdesk/pipeline/routes-cli.md` in the GrigDesk repository.

[Projects](projects.md) · [Pipeline](pipelines.md) · [Gates](gates.md)
