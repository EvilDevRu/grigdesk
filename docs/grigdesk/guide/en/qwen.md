# Connect Qwen

GrigDesk runs Qwen through the shared DeepSeek Harness on Linux with bwrap.
If the overview says “Requires Linux with bwrap”, select a server with that sandbox.
Until this requirement is met, checking for updates will not offer a version to install for Qwen.
Installing Harness for another agent on Windows or macOS will not enable Qwen.
In [GrigDesk Qt](settings.md#update-an-agent-in-grigdesk-qt), open **Settings → Agents →
Overview** and select **Update** in the Qwen row. One confirmation covers Qwen, DeepSeek and GLM.

In the web interface, open **Settings → AI providers → Providers → Qwen → Overview** to install, update, reinstall,
roll back, or remove the shared Harness npm package. These actions also apply to DeepSeek and GLM. If the card reports
an early build, select **Check for updates** and install the offered release.
[Managing Harness](deepseek.md)

## Access and models

1. In **Access**, open **API service and region**.
   - For Individual and Team plans from qwencloud.com, choose **QwenCloud Token Plan**.
     GrigDesk sets the subscription API address.
   - For **QwenCloud pay-as-you-go**, select the region that issued your key.
   - For Alibaba keys, choose an option in **Alibaba Model Studio** or **Alibaba Coding Plan**.
     Model Studio in Singapore is the default.
2. Save the model API key. You can keep using your existing service and key.
   Select **Recheck** to refresh the catalog.
3. Select a Qwen model in the chat or pipeline route.

GrigDesk also reads existing manual `modelProviders` declarations and their
`envKey` references. A manual catalog takes precedence over the service selector.

During a temporary refresh error, including an interrupted response, GrigDesk can use the confirmed model list for
this connection for up to five minutes after the last successful check.
Qwen's **Overview** shows the reason. If the service rejects the model API key,
Qwen becomes unavailable. Quota is checked separately.

## Connect QwenCloud Individual

Open Qwen settings and enter your Token Plan key in the access profile.
To view your QwenCloud quota, connect the account that owns this key.

### Sign in again in GrigDesk Qt

Your model key and the sign-in used to check your quota work independently.
If Qwen shows “Sign in required” under Limits, you can still chat with available models.

1. Select the key icon next to Qwen in the limits panel. You can also open
   **Settings → Agents → Access** and select **Qwen**.
2. Select **Sign in again · QwenCloud**, then **Open sign-in page**. Confirm sign-in
   with the same QwenCloud account. You can also copy the link.
3. Return to Qt and select **Connect and check**. GrigDesk uses your current model
   key and requests your Qwen quota. Check the result in the limits panel.

This option is available for an existing Individual connection. If the current key
is missing, check which account you signed in to. The ↻ button checks your quota
using the existing session and cannot renew it.
Once the link appears, **Cancel** closes the dialog immediately during polling or a settings save.
Qt shows separate messages for an unavailable sign-in service and an expired link.

## Quotas in the dropdown

- Select Individual or Team for QwenCloud Token Plan. When the public catalog
  publishes a night promotion, GrigDesk shows the eligible models and the
  22:00–08:00 UTC+8 window.
- The Individual quota refreshes after you sign in to QwenCloud. Seat quotas
  for Team are available in the console.
- For Alibaba Coding Plan and Model Studio trial quotas in Singapore or China,
  add an Alibaba Cloud console token for the same account and region.
- OpenRouter reports usage for the model key's spending limit, when one is configured.

If the console rejects your token, reconnect in **Access**. Select ↻ to refresh usage.

## Chat behavior

GrigDesk keeps the Harness connection open through brief server pauses. If updates
stop for a few seconds, wait for the reply. If the turn ends unexpectedly, check
which actions completed before you continue.

Harness retries temporary service failures, and the chat shows a pause and
automatically resumes the turn in the same session when needed. If retries run out
and the session is still available, the error card offers **Continue turn**.

Reasoning effort is available in chat and in the [stage dialog](pipelines.md#stage-executor-model-and-effort)
on QwenCloud, QwenCloud Token Plan, and Alibaba Model Studio connections, including
official Model Studio workspace addresses configured in `modelProviders`.
`qwen3.8-max`, its dated snapshots, and `qwen3.8-flash` offer `low`, `medium`, and `xhigh`;
`qwen4-max` and `qwen4-35b-a3b` offer `low`, `high`, and `xhigh`. The Reasoning toggle turns them off.
A third-party model on the same connection, such as `deepseek-v4.1-flash-1017`, offers
`low`, `high`, `max`, and the same toggle when the catalog confirms the provider, ID, and
Chat Completions URL. `none`/`off` remain service levels for older chats. Leave effort
unset to use the service default; ↺ next to the slider returns to it.

For QwenCloud Token Plan and Model Studio in Singapore and China, GrigDesk adds levels
from `models.dev` to the live list. A new model offers levels when that catalog publishes
them for the connection. For a manual OpenAI-compatible route, declare levels in
`modelProviders` using `capabilities.reasoning`.
[Qwen Code configuration](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/model-providers.md#override-reasoning-capabilities)

GrigDesk determines the context window and output limit for each model, including
third-party models on a Qwen connection. It checks the service's model list first.
For QwenCloud Token Plan, Model Studio in Singapore and China, Alibaba Coding Plan,
and OpenRouter, it fills in missing limits from `models.dev` when the provider,
model ID, and API URL match. GrigDesk refreshes this reference every ten minutes.
During a temporary outage it can reuse limits for up to 30 minutes after the last successful refresh.

For manual `modelProviders` entries, set `generationConfig.contextWindowSize` for the
window and `generationConfig.samplingParams.max_tokens` for the output limit. GrigDesk
reads these settings without contacting external catalogs.

The catalog lists the model's output limit when it is known. Harness calculates each
request's budget based on the mode. At least half the window remains available for history and
tools. If the window size is unknown, Harness uses 32,768 tokens. Pipeline requests and requests
with an unknown window or output limit allow up to 8,192 output tokens. Any lower limit still applies.
When the response reaches the limit, chat shows the reason and keeps the text received
so far. Select **Continue turn** to resume the same session with the latest limits.

Harness automatically condenses older history before a model request and keeps
recent messages. For example, with a window of 1,000,000 tokens and an output limit
of 262,144, `qwen4-max` with `xhigh` starts condensing at about 672,000 input tokens.
With `none`, the output limit is 131,072 and the threshold is about 800,000, as it is
for `qwen3.8-flash` with the same window and output limit. The GrigDesk context bar measures usage against 80% of
the window. [Chat memory and context](chat-context.md)

**Ask** requests human approval. **Auto** applies Harness permissions.
**Without confirmations** approves permitted actions. **Plan** allows read-only
operations. The sandbox exposes the selected work roots and granted MCP tools.
If a turn fails with `executor.modes(...).catch is not a function`, update and
restart the GrigDesk server, then resend the message.
Models with image support accept PNG, JPEG, GIF, and WebP in messages and follow-ups.
When the live model list does not declare modalities, GrigDesk confirms image input
from the public `models.dev` catalog. Direct API connections also have built-in vision
profiles for Qwen4 Max and 35B-A3B. An explicit service declaration or manual
`generationConfig` still takes precedence.
In the Qwen executor settings, **Allow writing to additional working folders** is on by
default. Turn it off to keep additional folders outside the launch folder read-only.
Plan mode forbids writing.
If Qwen in Auto mode asks to confirm an ordinary write to the current turn's artifact
folder with the toggle enabled, update Harness to DSH 0.2.4 or later.
[Manage Harness](deepseek.md).
Host mode has been retired. After switching from Qwen Code, GrigDesk retains the
visible conversation history and starts a new executor session. Later turns
continue that session.

## Create images and video

In a chat with write access, ask the agent to turn a drawing into a five-second video at 720p.
Attach the source file or give its path in the working folder. Keep your chat model selected.
Plan mode disables generation.

- Qwen-Image-3.5 and Qwen-Image-3.0-Pro can create and edit images. Version 3.5 also
  supports transparent backgrounds. The model uses a mask as a visual guide and may
  change pixels outside the white area.
- HappyWan creates videos and extends MP4 clips. It may return just the new segment.
  Specify a duration from 2 to 45 seconds and whether you want sound.

Use the automatic list for QwenCloud Token Plan or a direct QwenCloud or DashScope API.
Availability depends on the region and account. HappyWan Prime and 4K require API access.
Coding Plan never switches to a separate billing route.

Review the model, settings, prompt and paths before approving each job, even in Auto mode.
Find the output in the results folder for the current turn. Stopping the turn ends local
processing. Jobs already accepted by the service may still incur charges.
Check the job history before retrying.

## Independent review in chat

With a compatible Harness version, ask Qwen to run several independent reviewers
using `workflow`. This also works in **Plan** mode. Reviewers use the chat model,
receive separate assignments, and can read the granted working folders.
Open the `workflow` call to see the result. Click **Stop**
to stop the turn and its reviewers.

Update Harness in the Qwen executor's **Overview** tab to get `workflow` support.
Independent review is available in chat. [Manage Harness](deepseek.md)
