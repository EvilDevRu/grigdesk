# Routes

Open Routes and select a project. The catalog shows published routes and the initial
Scout flow. Select a stage in the graph or list to read its instructions, permissions,
and transitions. The JSON tab displays the authoring snapshot and lets you copy it.
Simulation evaluates transitions using the outcomes you select. Prompt preview renders
an instruction with the synthetic context you provide.

In GrigDesk Qt, choose the project to the right of the search field, or below it in a narrow
window. Type part of a route name to filter the list.

## Change a route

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
