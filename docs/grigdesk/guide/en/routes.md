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

When assigning checks, consider each stage's permissions. See
[how the pipeline checks the plan](pipelines.md#check-that-the-plan-can-run)
and when the profile can rerun tests during an audit.

### Assign tests to a custom stage

Ask in the route chat, for example, “Run the changed-tests suite before MY_CHECK and give
the agent the results.” You can choose any stage name. Use an isolated workspace and an
agent with read-only access to the code (`state-only`). Enable [browser](browser.md) access
separately if the agent needs to interact with a page.

The new sample profile runs matching changed tests with `changed-tests`. Use it when
test changes are required. An empty selection stops the check. For a custom profile, set
`policy.profileTests` to a suite name it supports. The [pipeline](pipelines.md) checks
the assignment at launch. Routes without this setting keep their existing behavior.

### Create or edit a route

1. Select **New route** or describe a change below the diagram. For example, “Reproduce
   the bug, check the cause with me, then fix it and run the project tests. I’ll commit it myself.”
2. Review the project, model and access mode. You can discuss the idea in read-only mode.
   The agent needs write access to save a draft. Select **Prepare draft**.
   Reply to the agent below the diagram or open the route chat.
   If your project stores routes in profile files, review and approve the file edits separately.
3. Review the draft diagram. **Refine with agent** returns to the project conversation.
   If you leave the section, use **Open draft** to return to the changes.
4. Select **Review changes**. Check all affected routes, shared stages and warnings.
   **Save route** or **Save catalog** publishes the entire validated version.
   Existing attempts keep their pinned route.

If another window changed the version, refresh and review it again. If you lost the response,
select **Check publication** to read the result of the original operation.
Demo mode offers built-in examples without contacting an agent.

### If the diagram is unavailable

Viewing and editing routes requires a server that provides the project map.
If GrigDesk asks you to update the server, update it on the selected computer and
choose **Retry**. The route list and **New route** stay hidden until the map loads.

### Working with a draft

Each profile has its own route chat. Describe what should happen for each outcome.
For example, “Add a review stage after TESTS in the feature route. If the reviewer
finds issues, return to implementation. On success, keep the original next step.”
Discuss ambiguous transitions with the agent. Before publishing, check which stages
were added or removed and review the changes to transitions and instructions.
If validation reports an error, ask the agent to fix the draft and check it again.

In `editor` mode the agent edits the authoring document with `routes`. In `profile-script`
mode it edits and checks the profile files, then loads the tested catalog into a draft.
For example, “Add a project check after TESTS” calls for checking the allowed commands
and preserving the previous successful transition.

The host check also covers fallback providers. If the report shows `glm:access_mode`,
check that the environment used for the check specifies your GLM access mode
(`api` or `coding-plan`). You do not need to share a key with the agent.

To restore an earlier route, ask the agent to restore the previous publication. It reads
that revision and prepares a draft. Select **Review changes**, check the summary and
choose **Save route** or **Save catalog**. New attempts use that publication.
Existing attempts continue with their pinned revisions.

## From the terminal

`routes editor`, `routes list`, `routes show`, `routes new`, `routes apply`, and
`routes validate` work with the same catalog. `routes revisions` and `routes catalog --hash`
read earlier revisions. To build the Go utility from source, run
`bash tools/build-go-utilities.sh "$PWD/bin/utilities"`. Run `routes --help` for command
arguments. Revision checks and publication receipts are documented in
`docs/grigdesk/pipeline/routes-cli.md` in the GrigDesk repository.

[Projects](projects.md) · [Pipeline](pipelines.md) · [Gates](gates.md)
