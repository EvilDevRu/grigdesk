# DeepSeek and GLM

DeepSeek and GLM use a compatible standalone Harness distribution.
Access and payment configuration depend on the selected service.

## Before you begin

Open [Settings](settings.md) → Agents → Overview, select **Install** next to DeepSeek
or GLM and confirm the plan. The two agents share one DSH package and use separate keys.
If the server runs on Android ARM64, confirm installation in the system dialog on that
device. Android may ask you to allow installs from GrigDesk the first time.
Qwen requires a Linux server with bwrap.

## What to do

1. Open Settings → Agents, choose the service and [add a profile](access-profiles.md)
   under Access. Choose a connection method and enter your key.
2. Wait for confirmation that the profile was saved. Check the version and availability on Overview.
3. Choose a model and access mode in chat. With GLM and DeepSeek, Ask prompts you before edits
   and commands. Auto lets the agent work independently in the allowed folder.
   DeepSeek also offers Read only, which blocks writes and commands. DeepSeek's built-in web search
   and public-page reading need no separate permission in any of its three modes.
4. Check DeepSeek balance, plan information and forecast in its popover.
   Follow the provider link for current terms.
5. If updates pause for a few seconds, wait for the result. GrigDesk keeps the Harness
   connection open through brief server pauses. You do not need to resend the task.
   If GLM reports a lost connection after sending, check the last actions and file changes.
   The operation may have completed. Resume in the same chat at the first unfinished step.

## Result

[Task discussions](tasks.md) use the permissions of the selected chat. Check the model,
working folder and project access before sending your first message.

### Choose a DeepSeek model

Choose Flash (`deepseek-flash`) for text and images. GrigDesk offers it when you first
open chat and uses it for pipeline stages without an explicit model selection.
With the updated Harness, saved V4 Flash and Flash Vision selections use Flash automatically.
If you selected V4 Pro for text, GrigDesk keeps that choice.

### Install, update, roll back, or remove Harness

For a local Android server, use the actions on the agent card. Confirm updates and
removal of the shared package on the device. GrigDesk can reuse a verified local copy
for reinstallation. Rollback is unavailable on Android. The steps below apply to
servers running on computers.

In [GrigDesk Qt settings](settings.md#update-an-agent-in-grigdesk-qt), open
**Agents → Overview → Check for updates**. When a new release is available, select
**Update** for any one of the eligible agents. Before you confirm, GrigDesk shows
the shared version for DeepSeek, GLM and Qwen and warns you if it needs to switch
from an external file to a managed copy. The external file stays unchanged.

In the web interface, use the following controls.

1. Open **Settings → AI providers → Providers → DeepSeek, GLM or Qwen → Overview**.
2. Select **Install** and confirm the proposed version. All three providers share one
   Harness release for the selected server. If an external file is selected, installation
   switches GrigDesk to the managed copy.
3. **Update CLI** installs a newer compatible release. **Reinstall** installs the same version.
   **Roll back** restores a previous version kept by the package.
4. **Uninstall program** disconnects the shared Harness. Settings and chat history are kept.

Chats keep using the previous version of Harness while GrigDesk checks the update.
If verification fails, the previous version stays active.

After upgrading GrigDesk, an older managed ELF with its installation receipt can still run
as an external copy. You can switch to npm with **Install** even when no update is available.
If the npm package disappears, **Install** or **Reinstall** restores it. **Uninstall program**
clears the binding when the package directory is gone. Rollback requires the package.
After the package is removed, the previous copy becomes external again — the dialog warns
about it; delete its file if it is not needed.

On Windows, **Install** downloads and verifies a standalone Harness executable.
The three provider cards share it and offer update, reinstall, and removal.
Rollback is available for npm installations. On macOS, the shared release
is available on Apple Silicon. Qwen chats require a Linux server with `bwrap`.

npm creates the `dsh` command when it installs the package; the provider is chosen with `-p`. GrigDesk adds
the npm prefix's `bin` directory to PATH and verifies `dsh --version` in the terminal, the same
way it does for other CLIs; the result is shown in the maintenance dialog. If the command is not
found, add the directory manually. For Qwen use `dsh chat -p qwen`.
GLM chat requires a DSH release approved for your connection type (API or Coding Plan).

`grigdesk-ctl deepseek install` uses the same plan on the running GrigDesk server and requires local sign-in. Use
`--tag vX.Y.Z` for a specific release and `--yes` for non-interactive installation.
Manual installation on another machine uses the same package.
[DSH commands and options](https://www.npmjs.com/package/@grigdesk/dsh).

### GLM chat access

**Ask** is the default. GLM can read files and search the project freely. You approve each
file write, edit and shell command, including repeated commands. For example, fixing a file
and running tests takes two approvals. Declining a request blocks that action. Subagents
leave changes to the main agent.

In **Auto**, GLM can edit files and run allowed commands in the working folder on its own.
In both modes, you approve requests for broader access, the launch of a project MCP server
and each call to its tools separately.

Chats previously set to Project edits now use Ask. Chats set to Auto keep that choice.
If your DSH version lacks support for Ask, update DSH in the provider settings or select
Auto if you want to allow independent edits.

Open **Available in this chat** above the paperclip. On phones, it sits to the left of the paperclip.
The dialog shows folder permissions, image input,
search configuration, available browser tabs, project MCP servers, and tool failure counts in loaded history.

- Select GrigDesk as the agent browser and share the tab with the chat.
- For web search, set the service variable `GRIGDESK_GLM_SEARCH_API_KEY` to a DeepSeek search key.
- Select a project MCP server in the dialog or send `/mcp name request`.
  If the required `grigdesk-work` server fails to start, GLM stops before its first model request.
- For extended work, send `/goal objective`. The activity feed shows each round and the outcome.
  Use **Stop** to interrupt the run. Send `/goal resume` to resume the goal.
- Ask GLM to delegate independent tasks. The feed shows child steps and results beneath
  their originating call, and child questions appear in the current chat's prompt panel.
- Send `/plan task` to start planning and review the plan. Send `/ralph task` to request Ralph.
- Enable additional workspace writes, workflow, and direct database clients in the GLM
  executor settings. The access dialog lists the folders the agent can write to.
- Turn on **Allow GLM schedules** in the executor settings and ask GLM to schedule
  a task. GrigDesk delivers the result to the same conversation when the window is
  closed. After a restart, GrigDesk checks current access before dispatching.
  Turning off the setting or archiving the chat pauses delivery.

In `deepseek chat`, `--add-dir` adds a writable project folder. `--schedule` enables
scheduled prompts for an open GLM terminal session in workspace-write mode.

In the DeepSeek executor settings, turn on **Allow writing to additional working folders**
to grant writes to attached folders on the next turn. In Auto, `Write` and `Edit` inside the
granted folders run without a question: the native sandbox decides. A path outside the granted
folders is returned by the tool with an escalation hint; confirmation stays for protected paths
(`.git`, `.env`, symlinks) and explicit access escalation.

The executor uses the available models and selected policy.
Keys saved through the window apply on the server without manual file editing.

### Images and video in GLM

In a GLM chat with write access and a **Z.ai API** connection, ask for a GLM-Image picture
or a CogVideoX-3 video. Videos can run for 5 or 10 seconds. You can request sound and
supply the first and last frames. Coding Plan keeps these tools disabled even if you
have also saved a separate API key.

Review the prompt, model and files before sending. Each approval covers one job, including
in Auto mode. The results folder for the turn holds the output. A job already accepted
by the service may still incur charges if you stop the turn. Check its status before retrying.

## Limits and recovery

GLM's ordinary API and Coding Plan are separate access profiles with separate keys and limits.
One executor profile is active at a time.
The external release of Harness 0.2.3-alpha.2 lists GLM-5.4 in both profiles.
The ordinary API catalog also lists GLM-5.3-FlashX and GLM-5.3-FlashX-Legal.
Chat requires a build approved for the selected mode. Model responses depend on access at Z.ai.
DeepSeek cannot identify the account belonging to a replacement key during sign-in.
Replacement requires explicit confirmation; cancelling keeps the old key.
Confirmation preserves the profile ID and history but starts a native session without previous memory.
Signing into an inactive profile does not activate it.

Metadata checks make no paid model request and do not prove API-key acceptance.
Prices and models change; this guide does not fix prices. Harness primarily restricts writes to the working folder;
additional paths may require permission. Supported project MCP servers do not start in read-only mode.
The distribution checks update compatibility. Operations with unknown outcomes are not repeated automatically.

The model list may take a little longer to appear after you install or update Harness.
On the first catalog refresh, GrigDesk extracts and verifies the new distribution.

If GLM or DeepSeek reports a lost connection to the model on a route with broken IPv6,
update the standalone Harness to a build with the IPv4 and IPv6 fallback fix.
Once a compatible build is installed, the next turn uses it without restarting GrigDesk.
Open the same conversation and continue where it stopped.

When GLM reports an exhausted Coding Plan quota, GrigDesk ends the turn without scheduling a one-minute continuation.
Check the reset time in GLM limits and resume after recovery. The Z.ai response code identifies this failure
even if Harness labels it a rate limit.

If Z.ai returns code `1311`, the model is unavailable on the current Coding Plan.
GrigDesk shows the reason and ends the turn. Select an available model in the same conversation.
An expired subscription, an account restriction, or a key type restriction also gets a specific message.

GrigDesk can resume the same turn after a delay if the request rate is temporarily limited.
Earlier progress updates stay in place, and the final reply appears at the end of the turn.
If an older conversation ends with a progress update, scroll up to the start of that turn.
Earlier versions could replace one of the first updates with the final reply.
Updating the server preserves the order of existing messages.

If a background subagent receives code `1302`, GLM can give it a follow-up task in the same turn.
The feed shows the new steps under the follow-up call and keeps the warning under the first call.
Earlier GrigDesk versions could stop the entire turn and report a lost connection after sending
the request. After updating the server, check which actions completed and ask GLM to continue
from the first unfinished step in the same chat.

If GLM reports that its mandatory policy check failed while writing a long document,
an older GrigDesk version may have mishandled non-ASCII text. After installing a version
with the fix, send a new message in the same conversation: "Continue where you stopped;
check the saved files first." There is no need to clear history or reset memory.
The operation is not repeated automatically. This general policy-check error can also
have other causes that need diagnosis.

In earlier GrigDesk versions, compacting tool output from a previous turn could stop GLM
with a message that the native gate had not confirmed the result. After updating GrigDesk to
a version with the fix, continue in the same conversation. First verify any actions already taken.

If GLM stops with a message that completion of the GLM tree could not be verified, the server
could not match a child session to its parent's catalog. Older Harness builds could show this
error after rejecting a subagent launch. Update Harness to a build with the fix and check the
actions already recorded in the feed before continuing in the same conversation.

## Related articles

DeepSeek Harness alpha.2 carries additional settings across process restarts.
The selected launch mode still controls chat permissions.

[Conversations](chats.md) · [Working folder](chat-workdir.md) · [Settings](settings.md)
