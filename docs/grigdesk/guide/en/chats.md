# Conversations with agents

A conversation stores messages and a draft. Its executor runs on the selected server in the specified working folder.

## Keeping a conversation across an update

Wait for running and queued turns to finish. Save important drafts and check that the latest
replies are visible. Make a [backup](data-and-backups.md). Update the server, web app and Qt
together. Reload open tabs and check that Qt is connected to the intended server. If the app
reports a compatibility issue, keep your draft and check the versions before sending.

At startup the server checks for replies awaiting storage. After a disconnect, check the
history to see if the server received your question. Before resuming interrupted work with
a new message, check which actions the agent has already completed. Context depends on
access to the original executor session. Test it in a separate conversation by asking the
agent to recall a detail shared before the update without repeating the detail.

## Before you begin

Configure an executor in settings. Models and effort levels come from the installed CLI or live catalog
and depend on your account and version. If an executor is missing from the model list, use the action
with its name at the bottom, when offered, or open Settings → AI executors.
Its card explains “Not installed”, “Setup required” or “No models” and the next step.
It appears automatically after successful setup and model loading.

Effort depends on the model. Context size appears separately from the name;
an unknown size does not mean access was denied.

## Reasoning and depth

When the model and connection confirm that reasoning can be turned off, the conversation
header shows a Reasoning toggle next to effort. Turning it off applies to the next turn and
is saved in the conversation. Turning it back on restores the previous depth or the service
default. The ↺ button next to the slider leaves the Default setting.

The toggle does not appear for models with mandatory reasoning or for an executor without
a chat model catalog. Kimi's `always_thinking` profile keeps only depth; Tripo's 3D
generation is unrelated to the toggle. Saved `none`/`off` values in older chats open as
turned-off reasoning. Changing the model removes an unsupported value while keeping the
depth when the new model accepts it.

When a Codex model offers `persistent`, the agent has more time to work on a single request.
It can test hypotheses and refine the result over several iterations. Hover over the effort
slider to read about the available modes.

An executor card carries its own settings in an expandable panel. For Claude there is a
“Co-Authored-By in commits” toggle: the project rule is to keep co-authorship trailers out
of commits, so the toggle is off by default. Turn it on deliberately — a clean commit
message remains the norm.

## Change chat settings in GrigDesk Qt

Below the message field, select the model name, the effort and speed indicator, or the
shield. On narrow screens you may see just the icons. Your draft stays in place.

- **Model.** With multiple agents, select a group or All models. Search by model name,
  ID or agent across all groups. Select the star next to a model to pin it in Quick picks.
  Recent models also appear there. With one agent, pinned models appear at the top
  of the list. Favorites are saved on this device separately for each connection.
  When you switch models, supported effort carries over, and supported speed carries over
  within the same agent.
- **Response settings.** Select the effort and speed for future messages. Use the
  ellipsis to see additional levels when available. Once the change is saved, select
  Undo to restore the previous value. You can undo changes one at a time while the panel is open.
- **Access mode.** Choose the permissions and select Change mode. When selecting a different
  model, choose access again if the agent offers a choice. Use the back arrow to return
  to the search results. Confirming a switch to another agent resets the agent’s memory.
  Your messages stay in the chat.

## What to do

1. Open Chats, select or create a conversation and choose an executor, model and available effort level.
2. Check the working folder and permission mode. Modes differ by executor;
   read-only restricts actions, while automatic mode can allow changes without individual questions.
3. Write a request, attach materials if needed and send. Watch tools and confirmation requests.
4. A message sent during work either steers the current turn or queues for another, depending on the executor.
   The interface shows its status.
5. Stop interrupts work and shows “⏹ Turn stopped.” alongside completed actions.
   After a network interruption, inspect what already happened and the reason before resuming.

If a model in DeepSeek Harness reaches its output limit, the conversation shows
why it stopped and keeps the text received so far.

Once a message sent into the current turn is confirmed, the feed shows your clarification
among the agent’s actions. If the message is off-screen, the feed scrolls to its start.

In the main app, each chat card shows a circular project avatar on the left and a model badge in the provider’s
color on the right. A chat without a project shows a folder icon. In a conversation without a task,
you can use the Project picker in the header.
Pickers and search fields have the same height, including search inside the open project menu.
A ring in the agent provider’s color spins around the icon during a turn or context compaction.
The working folder menu beside it lists the selected project’s repositories. When a project
filter is active on the left, a new chat starts with that project selected.
On phones, both fields are in the Workspace section of the conversation options.

In **GrigDesk Qt**, each chat row shows the provider icon on the left. Codex is green and
Claude is orange. A chat bubble appears if the icon is unknown. Hover over the row to see
the model. The project name appears before the message preview in the full list. When
you select a project on the left rail, its name appears only in the list header.
An unread reply gives the chat a bold title and a highlighted time or date, even with
previews off. The bar on the left marks the open chat.

In the Qt transcript, each reply shows the provider and model for that turn. Changing
the model in the composer leaves earlier labels intact. A chat bubble appears when
the provider is unknown. Select **Activity** to read the agent’s updates and see tool
calls. A check mark indicates a confirmed success. Select the count next to a tool
to see each successful call in a series. Search the loaded history by tool label
or original name to expand the matching step. Questions and errors remain visible.

**Copy** preserves the original formatting syntax of the reply. Each code block has
its own copy button. You can expand long blocks. **Reply** adds a quote to your draft
and keeps your existing text and attachments. Send the message when you are ready.
In narrow windows, table values can appear next to their column labels. Wide tables
scroll horizontally. Select an image in a reply to enlarge it. The first four images
load automatically. Select **Load** beside a caption to view another image. If the file
is unavailable or the image points to an external site, the caption remains visible.

In GrigDesk Qt, select **Watch**, **Listen** or the linked file name in any agent’s reply.
Once the file loads, a player opens above the message box. You can pause, seek and
select **Download** to save the recording. To save it without playing it, select
**Download** in the message and choose a folder. Uploaded attachments have both
buttons next to the file name.

Select **Full screen** to expand a video. Press Space to pause or resume and the left or
right arrow key to skip back or forward 10 seconds. To return to the chat at the same
playback position, select **Exit full screen** or press Esc. The close button stops
playback or cancels a download in progress.

The client supports video files up to 1 GiB, including MP4, MOV, MKV, AVI and WebM, and audio
files up to 256 MiB, including MP3, WAV, FLAC, OGG, Opus, AAC, M4A and AIFF. If the built-in
player cannot decode a recording, open it in your system player or download it.
Files in a working folder or run folder require a server with chat media support.
If you see only a plain text label, check your Markdown setting and ask the agent to
link to a file saved on the selected machine. For a `.ts` video, ask the agent to label
the link **Watch**. Web links open in your browser.

If the agent shared an interactive HTML preview, select **Open preview** beside its file name.
This button appears in the agent’s reply when Markdown is enabled. Qt fetches the file from
the selected machine and opens it in your device’s browser, including over a relay.
To view it again, select the button in the chat again. The preview must be a self-contained
HTML file of up to 1 MiB from this conversation’s run folder. Images and scripts from other
sites do not load. If the file has been deleted, ask the agent to recreate it.

The Task picker in the header shows each task’s number, title, and board logo. When multiple
boards are enabled, the All and board buttons appear below the search field, just like in the
model picker. Search covers all boards. A single board uses a flat list. Choosing a task changes
the conversation’s working folder after confirmation. Choose “no task” to unlink it.
When a linked conversation has no custom name, its card and header show the task title
from the board. They show the task number while the title is unavailable. Use the pencil
in the header to set a custom name. Clear the field to use the task title again.

For GrigDesk work, agents are instructed to read help and use available built-in tools and commands.
External tasks use `tracker`. Viewing pipelines and changing settings do not require Vite or an application build.
A dev environment is for testing interface changes or your explicit request. If a command is unavailable,
the agent uses the built-in browser within its granted access; missing access remains a separate limitation.

Touch controls retain their full hit areas for model, mode and task selection, including compact landscape headers.
While an image attachment loads, its frame shows “Loading image…”. The thumbnail appears in the same frame,
so the messages stay in place.

If the selected model does not accept images, the agent opens the picture with an image-reading tool.
When that tool is unavailable or refuses, the agent calls `grigdesk_vision` with the `describe` action
and the attachment path — if the executor supports one-off analysis. The server sends the picture to a
vision model of the same executor and returns a text description; no separate setting is required. The
check also works in Read-only mode. The reply is marked as untrusted model text, and wording inside the
picture is not treated as an instruction to the agent.

Click an image to view it fullscreen. Pinch to zoom and drag with one finger. Double-tap zooms into a point;
repeat to fit the image. “1:1” shows original size or returns a zoomed image to fit.
The header, arrows and counter stay in place. Arrows select the next image; desktop supports dragging and wheel zoom.
Android gestures require an updated APK.

While the agent is replying, hover over the details at the bottom of the conversation. The tooltip groups the model,
full working path, remaining account quotas with reset times, and extra directories. In a short window, move the
pointer onto the tooltip to scroll it. All extra directories are also available under “+N”.

Claude and Codex can offer a speed for the next turn. Fast and Ultrafast require confirmation from the installed
executor for that model and consume more quota or credits. Codex Fast availability does not imply Ultrafast.
New chats start at Standard speed. This disables acceleration from the first message,
even if another chat uses Ultrafast. Older chats without an explicit choice may display
“Executor default” when the list is closed. They inherit the executor’s settings.
This option does not appear in the open list.
An explicit choice in a Codex chat overrides the executor’s speed setting for the next turn.
The Codex warning “will be omitted from requests” means the model does not list support
for that speed, so Codex will skip it.
Codex keeps a base session speed of its own — from its config.toml or in the chat history. When it
differs from the chat choice, the first turn shows a note: with an explicit choice it explains which
speed actually runs; in an older chat without a choice it warns that the chat inherits acceleration
you never selected. In the Codex executor settings, the `service_tier` field gets a warning when the
configured tier is not supported by the default model.
If the model catalog times out or is incomplete, Codex applies your saved settings
and skips the tier warning.
Use Recheck in executor settings if capability data is stale.

If a model temporarily disappears from the Codex catalog, GrigDesk keeps it for the
current profile for five minutes. If it is still missing at the next successful check
after that period, select an available model in the conversation header.

Chat cards load in batches of 40 while scrolling. Show more fetches the next batch even when the list fits.
Archive and search load separately; counts cover all server conversations.
When the server first builds the list, it checks the saved conversation files.
Later starts reuse cached cards. A saved conversation can open before the full list is ready.
New conversations from other windows or devices appear after a server notification without reloading or losing
open messages or list position. Restored archived chats stay active after reload even without new messages.
Closing a chat moves it to the archive. Its agent process can stay alive between messages to continue
background tasks. The regular pool may release idle processes; running turns and agents
with background tasks stay protected. Live processes appear in Settings → Runs → Live agent processes.
Qwen stops its process after each turn and preserves the session for the next message.
To pin a chat, hover over its row and click the pin. On a touch screen, open the row’s
“⋯” menu and choose “Pin chat”. Click the same button or choose “Unpin chat” to undo it.
A pin next to the title marks a pinned chat.

Pinned chats appear first among matching results in the active list and archive.
Pins survive archiving and appear in other windows connected to the same server.
A new answer can move a chat up within its group. The list keeps its position as rows move.

**One chat on several devices.** Connect the apps to the same server and open the same
conversation. A question sent from your computer and the agent's reply will appear on your
phone. You can ask the next question from either device. If the server accepts two separate
questions almost simultaneously, it processes them in the order it accepted them.

In **GrigDesk Qt**, check the label by the input field while the agent is working.
“Clarify the current turn” sends a follow-up to the running agent if it supports this.
“Send after the current turn” queues a separate question, for example when you attach
a document. You can stop a turn started in this window while the queue is empty.

Each window keeps its own selected chat and reading position. Qt keeps drafts in memory
in that app. When the connection returns, the list and the open conversation refresh
automatically. A chat deleted on another device closes. If Qt says the chat changed and
your question was not sent, check the updated history and send the draft if it is still
relevant. If delivery is unconfirmed, wait for the check and review the conversation
before sending again.

Opening a card loads the last 40 messages. The list highlights the open conversation.
On desktops and tablets, the colored GrigDesk icon sits near the left edge of the top bar.
On phones, the logo, the CPU/RAM row, and chat search share the same left alignment.
On Android phones, the project picker and the New chat button sit at opposite ends of the search row.
After launching the app or going back to the list on a phone, open a card to see its transcript.
On a phone, the system Back button in an open conversation returns to the chat list,
not to whichever section you visited before. The next press follows the section history;
at the start of the history the app is minimised. Inbox (message → queue) and Settings
(section → section list → close) work the same way.
Scroll up or click “Earlier messages” between
the divider lines at the top of the transcript; the current line stays in place.
The button shows a spinner while loading.
If new messages arrive, use “Jump to new messages”; you can keep loading older history before jumping.
If refreshing history before sending fails, the reason appears beside the composer and text and attachments stay drafted.

## Result

Answers and actions remain in the transcript. Unsent text is saved as a draft.
If you rename the conversation while the agent prepares its first reply, your title stays in place.
Loading earlier messages preserves your draft text. Renaming the conversation in another window keeps draft attachments.
Questions prepared from help open a separate conversation and wait for you to send them.
A draft with review notes from Code keeps the selected task and working folder.
After reopening it, check both in the conversation header and send the notes.
Open a sent image from its thumbnail or a document from its named link.
The context indicator tooltip shows the saved measurements from the completed turn.

In the main app, Mermaid blocks in answers appear as diagrams. Select “Show code” to see the source
and “Show diagram” to return to the image. If rendering fails, the transcript
shows the source with a message. Qt lets you switch views for simple chains
and displays the source for other diagrams.

In the main app, an ellipsis next to a tool call indicates that its result is pending.
When the result arrives, a check mark indicates success, or a cross appears with an error message.
For Bash, the exit code appears beside the cross when available. Expand the row to see
the command output.
In GLM, a regular Bash call has a single card. A background command has a separate
completion line that omits the command text.

New answer blocks preserve earlier replies and steering messages in their order.
In a long turn, the hidden-step count stays at the start of the feed. Steering
messages keep their place among visible actions. While the turn history syncs,
messages already shown stay visible even if a later page fails to load.
When you reload the history, each steering message and reply block appears once.
If you sent the same text twice, both messages remain in the conversation.

A Bash row with the edit icon and the title "→ 2 files: a.ts, journal.md" is a
command that wrote files (`cat > … <<EOF`, `tee`, `sed -i`). Codex on Ultrafast often
writes code this way instead of a separate edit: expand the row to see the full paths
and the command. The code itself is not duplicated in the feed — it is on disk.
A plain command without a write keeps the terminal icon.

## Limits and recovery

If an executor disconnects during a work tool call, the server keeps serving other
conversations. An action already in progress may complete even if its response is
lost: check the result before repeating it.

Chats use the executor's active [access profile](access-profiles.md). Switching keeps messages;
a note explains when a new native session is needed. If sign-in is required, restore that profile.
Another account is not selected automatically, and a turn with an unknown outcome is not replayed.
“New session…” notes stay in history before the agent's work, rather than pinned by the composer.
New reasoning, tools and answers appear after them.

GigaCode is temporarily unavailable in chats and pipelines until its integration is checked separately.
In long conversations, the original question may be in unloaded history; receiving the answer does not duplicate it.
Changing executor resets agent memory while preserving the visible transcript.
Account quota, model context and current-turn output are separate measurements.
An agent stops when its session ends; a promise to report later does not create a background job.

A failed history or card batch keeps already displayed content; use Retry.
An expired list cursor automatically reloads the previous depth; Refresh list remains available if the network fails again.
Unread status is shared across devices. Android needs an updated application for these behaviours;
the server cannot replace its embedded interface.

On startup, the server brings replies saved by the previous version into the conversation
next to their questions. An interrupted turn keeps its saved steps and shows “Continue turn.”
If the agent finishes during shutdown, the completed reply replaces the interruption
message and the action disappears.

The `/clear` command clears the transcript and resets session memory in one step.
Once it succeeds, restarting the server will not bring back an old reply. If a turn was already
accepted in another window, wait for it to finish before clearing. If clearing started
first, send your message after it finishes.

Large history still loads in batches. If repeated concurrent changes prevent a fresh history load,
loading eventually shows an error and Retry rather than waiting forever. Local edits remain saved.
Reading an older reply never hides a newer reply, even if acknowledgement is delayed.

After returning from the background (the app was minimized while you worked on the computer),
the list and the open conversation catch up on their own: the window re-proves that the event
stream is alive, and "restoring connection" does not stay on screen after loading. A stream that
died in the background without an error is detected by its missing heartbeat and replaced; a
request that arrives while the machine is reconnecting waits for the connection instead of
becoming a load error. If the server is busy and reconciliation fails, it retries by itself;
"Connect now" skips the wait. Android needs an updated application package.

## Related articles

[Memory](chat-context.md) · [Working folder](chat-workdir.md) · [Settings](settings.md) · [DeepSeek](deepseek.md)
