# Conversations with agents

A conversation stores messages and a draft. Its executor runs on the selected server in the specified working folder.

## Keeping a conversation across an update

Wait for running and queued turns to finish. Save important drafts and check that the latest
replies are visible. Make a [backup](data-and-backups.md). If you are upgrading from monthly
JSON files, have the administrator [transfer and verify the history](data-and-backups.md#moving-chat-history-during-an-update)
before starting the server. Rolling back after new turns requires a current export.
Update the server and the Qt client together. Check that Qt is connected to the intended server. If the app
reports a compatibility issue, keep your draft and check the versions before sending.

At startup the server checks for replies awaiting storage. After a disconnect, check the
history to see if the server received your question. If the server reports a conflict
with an older submission after migration, look for that question and reply in the history.
If the outcome is unclear, ask the administrator to check whether the agent ran.
For an old undelivered message, use the retry action on that message once you have
checked the history. This keeps its original ID, time and position in the conversation.
Before resuming interrupted work with
a new message, check which actions the agent has already completed. Context depends on
access to the original executor session. Test it in a separate conversation by asking the
agent to recall a detail shared before the update without repeating the detail.

When working with large files, GrigDesk may omit previews of changes or tool output.
The activity log shows a notice and the turn continues. Check the action's result in
the log. You do not need to repeat an action just because its preview was omitted.

If a turn stops with a 32 MiB Codex line error, GrigDesk could not safely shorten
one message. Other chats keep running. Check which actions already completed, then
ask the agent to resume from that point. If you need a large result, ask the agent
to save it to a file. You can keep your chat history.

If a turn stops because the server could not save the history, check the free disk
space on the server. Reopen the conversation and compare the saved actions with
the results in the working folder. The server tries to save the most recent steps
you saw along with the reply. A command may have run even if its step is missing
from the history. Check its result before running it again.

## Resume work after exiting Qt

Open a chat with the orange **Interrupted** label or pause icon. Review the saved steps.
If server shutdown interrupted the last turn, choose **Resume where you left off** when
the chat is idle. Qt sends a new message asking the agent to check completed actions and
finish the work. Your draft text and attachments stay separate. Context depends on whether
the original session is still available. A manual stop does not show this button.
Review and resend messages that were still queued when the server stopped.

## Before you begin

Select **New chat** and start typing. Select the model name below the input to choose
an agent. If the list has loaded, you can switch models, adjust response settings and
choose permissions while the server creates the chat. On the first connection you can
type and attach files while the models load. Select **+** again to return to the draft.

Select **Send** once. GrigDesk sends your message after confirming the model and settings
for the new chat. To cancel, select the cross in place of the send arrow. Editing the draft,
changing the model, response settings or permissions, switching conversations or losing
the connection also cancels the pending send. After making changes, select **Send** again.
You can send `/` commands and `$` skills once the model loads. If creation fails,
resolve the issue and select **Retry**. Your text stays in the input. Check your draft
and send it again.

If you switched conversations before the settings were saved, reopen the new chat from the list.
Qt applies the selected model, permissions, effort and speed if the chat is still empty,
its original settings still match, and your choices are available. If Qt shows a warning,
confirm your choices again. Your text and attachments remain in the draft. Select **Send**
again to send it. Unsaved settings are cleared if the connection drops or you switch machines.

A clock in place of the plus sign means GrigDesk is finishing a previous operation,
such as confirming delivery of a follow-up. You don't need to click again.

After you connect DeepSeek on Windows, Flash may appear first. Other available models
will appear once Harness finishes checking the catalog.

If there are no models for chat, open Settings → Agents.
When the model list is empty, the Agents button in Chats → New chat opens the overview
where you can install an agent or configure access.
Check the installation, selected [access profile](access-profiles.md) and Models tab. Models and effort levels come from the installed CLI or live catalog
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

In a connected chat, the [dictation](speech.md) microphone is at the bottom right,
just left of the send arrow. On a phone, the context ring and the button to stop
the agent appear above these buttons, to the right of your text.

By default, the message field in GrigDesk Qt grows with the text. An empty field and a single line take
one line; typing, pasting and wrapping by width expand it up to three lines, and longer text
scrolls inside the field. The cursor stays visible, deleting lines shrinks the field at once,
and after sending it returns to one line. The field grows upward without moving the button
bar. Attachments and the status notice take their own rows.

Select **Expand editor** in the upper right corner to enlarge the field. Press it again
to restore automatic height. GrigDesk remembers your choice for all chats on this device,
even after a restart. In a narrow window, the button disappears and the field uses automatic
height. Widen the window to return to your chosen mode.

While you read earlier messages, growing the field does not jump the thread
to the end. Inside the field, scroll with the mouse wheel or the arrow keys, or with touch
on a phone; the scrollbar is shown only when the text overflows.

- **Model.** With multiple agents, select a group or All models. Search by model name,
  ID or agent across all groups. Select the star next to a model to pin it in Quick picks.
  Recent models also appear there. With one agent, pinned models appear at the top
  of the list. Favorites are saved on this device separately for each connection.
  When you switch models, supported effort carries over, and supported speed carries over
  within the same agent.
- **Response settings.** Select the effort and speed for future messages. Use the
  ellipsis to see additional levels when available. Once the change is saved, select
  Undo to restore the previous value. You can undo changes one at a time while the panel is open.
  With Default selected, the indicator below the message field shows the model’s default
  effort from the catalog, such as High. If the level is unknown, it shows Default.
  To set a specific level, select it in the panel.
- **Access mode.** Choose the permissions and select Change mode. If the new model has
  only one available access mode, Qt selects it automatically and switches models
  immediately within the same agent. If several modes are available, choose one and
  confirm the change. Use the back arrow to return to the search results.
  In an existing chat, confirm the switch to another agent. This resets the agent’s
  memory and keeps your messages in the chat. Before the first message, you can switch
  agents without a reset while the draft has no session.

While speed or effort settings are saving, you can choose a different model, change
permissions, or send a message. GrigDesk keeps one action and runs it once the settings
are saved. A clock on the Send button means your message is waiting. You only need to press Send once.

To cancel a waiting message, edit the text or attachments. If you switch chats, lose
the connection, or the settings fail to save, the message stays in your draft.
Check the settings before sending it again.

To start a conversation, select **+** in the list, **New chat** on the empty screen, or use
the keyboard shortcut (Ctrl+N by default). No creation dialog opens. GrigDesk remembers the project
selected on the left when you made the request. If none is selected, it uses the project of the
last conversation you opened or created. If there is no such project, the chat starts without one.
GrigDesk uses your preferred model, then your most recently used model, then the first available one.

If you select **Choose automatically** or your saved access mode is unavailable, Qt looks for
Read-only first. If unavailable, Qt selects the first mode that allows automatic selection.
Check the permissions using the shield below the message field. If no model is available,
GrigDesk explains why. Your draft stays on your device until the model is confirmed.
Change the project, folder, and task in the
conversation header: the project, folder, and task buttons (or the line below the title on a
narrow screen) open the corresponding tab. Changing a project or repository usually takes
two clicks. Choosing a worktree or task and replacing a saved path each require one confirmation.
See [Working folder](chat-workdir.md) for details.

## Choose a command or skill in Qt

Start a message with `/` to see the selected executor’s commands and any skills it calls
with `/name`. These rows are marked “Skill”. Start with `$` to search skills only.
Type a few letters to filter the list. Tap a row or use ↑ and ↓ and your send shortcut
(Enter or Ctrl+Enter, depending on your settings). The shortcut selects the highlighted
row and skips disabled commands. Tab inserts the name without sending.
Esc closes the list and keeps your draft.

If a command takes an argument, add your request after the space. For example, select
`/plan` in GLM and describe the task. Qt inserts skills in the executor’s own format.
For example, if GLM has a `/review` skill, both `/rev` and `$rev` will find it.
Codex skills appear under `$` and keep the `$name` format. You can attach files to the request.

The list depends on the selected executor and profile. Some commands and project skills
appear after the first reply in the chat’s working directory. After you change directories,
the next turn refreshes the list. If you switch the active profile in another window,
Qt updates the open chat’s list and keeps your draft. In isolated mode, Kimi sees
the skills for that chat only.

In DeepSeek and Qwen, send `/plan` or `/plan off` on its own to switch modes.
To send a task to the model immediately, add it after `/plan` or attach a file.
If the executor cannot confirm the switch, the request will not reach the model.

Dimmed rows explain restrictions. Run service commands without attachments while the agent is idle.
Open context details to [reset memory](chat-context.md). Use the chat menu to clear messages.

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

In **GrigDesk Qt**, open the **Project**, **Folder**, or **Task** tab in the popup below
the conversation header. On the **Folder** tab, one search filters repositories and worktrees.
A check mark identifies the current folder. Check the branch and full path before switching
to a worktree. Searching leaves the chat unchanged. Escape, clicking outside, and Android Back
cancel the choice. Qt shows a saved custom path in a separate row and has no manual path input.

In **GrigDesk Qt**, each chat row shows the project avatar on the left: the uploaded
icon or the first letter of the project name on a colored tile, or a folder for a chat
without a project. A small provider icon sits in the avatar’s bottom-right corner: Codex
is green, Claude is orange, and a chat bubble appears if the provider is unknown. It stays
visible even while the agent is idle. A ring in the theme’s accent color spins and pulses
gently around the provider icon while the agent works. A yellow ring means the agent is
waiting for an answer or permission in that chat. Dismissing a notification keeps the
ring yellow. Once all requests in the chat are closed, the ring returns to the accent
color if the agent is still working, or disappears if the agent has finished.
The ring also appears in background chats and stays still when animations are off.

The message preview or draft starts directly below the chat title. The preview shows
the labels of Markdown links. Open the conversation to follow a link.

In **GrigDesk Qt**, **Draft** refers to text and attachments on this device.
Paste an image without text and the list shows **Draft (image)**. For multiple
images it shows **Draft (images)**. Other attachments appear as **Draft (file)**
or **Draft (files)**. Once you add text, its first few words appear next to **Draft**.
When the server confirms receipt, the message preview returns unless you have
already started another draft.
Hover over the row to see the project name, provider, and model.
To keep the model visible, turn on **Settings → Chats → Chat list → Models in chat list**.
A narrow row shortens the name. Hover over the row to see the full name.
While the list of models loads or a model is unavailable, the row and the chat menu
may show a shorter model name. Your selection stays the same.
When you select a project on the left rail,
its name appears below the search field. Matching text is highlighted in chat titles and previews.
An unread reply gives the chat a bold title and a highlighted time or date, even with
previews off. The bar on the left marks the open chat.
In **GrigDesk Qt** a chat is marked as read automatically: when you open it and the latest
messages are shown, and when a new reply arrives while the open chat is visible in the
active window and you are at the end of the transcript. The mark stays if the window is
minimized or inactive, another section is open, only the list is visible in a narrow
window, you scrolled up or are searching the transcript, or while the history has not
loaded. The check repeats when you return to the window, open the chat or scroll to the end.
The manual **Mark as unread** command in the chat menu is kept until the next reply or
until the chat is reopened.

In **GrigDesk Qt**, the bell next to Settings counts pending requests across all chats
on the connected computer. Select it to see the list. Use **Filters** in the chat list
to find unread replies.

In an open chat, questions and permission requests appear above the message box.
You can reply on the card even after dismissing the popup. The chat icon in the request
details opens that card and keeps your draft answer. Opening the chat sends nothing.
Use the arrows next to “Request 1 of 2” to switch between requests. Select the heading
to collapse or expand the card.

- If the agent embeds an image or links to a local image file, a preview appears
  below the question. Select it in the chat or in the notification details to zoom in.
  Use the back arrow or press Esc to return to the question. Your selections and any
  text you entered are preserved.
- When an agent asks for permission, check the action. Select **Details** to see
  the full command and parameters. For a standard request, select **Allow** or **Deny**
  in the chat, on the popup card or in the list. The decision applies to that request only.
- For SSH, open the card in the chat or select **Review command** in the notification.
  Check the user, address and connection tab. Scroll through the code between the address
  and the decision buttons. In the chat, the four-corner icon enlarges the preview when
  there is room. In a very short window, collapse the card to return to your message draft.
  The copy button at the bottom left copies the entire command. **Allow once** (**Allow**
  on a narrow card) approves one run of the entire command. Select **Deny** to decline.
  When **Skip confirmations** is on for this session in the [SSH panel](plugins.md),
  new commands run without a request card.
- Select one option with a radio button or tick multiple checkboxes. Some options have
  a description below the title. Select either the title or the description to choose
  the option. If **Other** is available, select it to enter your own answer.
  Switching back to a listed option keeps your text as a draft. The agent receives
  only the selected answer. Questions without options show the text field immediately.
- A form can contain several numbered questions. An asterisk marks required questions.
  The counter shows your progress, for example “2 of 3 answered”. The buttons stay
  at the bottom as you scroll. Select **Send** to submit all answers together.
  From the notification list, select **Reply** to open the form.
- Click the text or the close icon to dismiss the popup without answering. The popup
  also disappears on its own. The request stays under the bell until the agent closes it
  or you answer on this or another device.

In Qt, the icon in the chat list shows the current provider. In the transcript, each
reply shows the provider and model for that turn. If the server restarts during a turn,
both the agent’s updates and the interruption notice keep that label. Changing the model
in the composer leaves earlier labels intact. A chat bubble labeled “Agent” appears
when the provider of an older reply is unknown.

Select **Activity** to read the agent’s updates and see tool calls. Each action has
its own row. Updates and results appear in that same row.
A check mark indicates a confirmed success, a red sign an error, a spinner
means it is running, and a neutral sign means the result is unknown. Edited files show
line counts and an arrow: select the action row to expand its diff. On a wide window it
is shown in two columns, “Before” and “After”; on a narrow one it is shown as sequential
lines. Green background and “+” mark added lines, red and “−” mark removed lines, and
grey marks context. If the agent did not provide a patch, the file name and “Diff
unavailable” are shown.

If you send a clarification with **Activity** expanded, it appears just below the
current action. An expanded command stays open, and new actions appear below your
message. If you collapse **Activity** while the agent is working, the clarification
appears in the chat. After the agent replies, expand **Activity** to see the same
sequence of events.

If you stop the agent, expand **Activity** above the stop notice to review earlier
updates and tables from that turn. When **Activity** is collapsed, those updates
stay out of the transcript as you scroll.

If a warning appears next to the progress summary, expand the timeline. A blocked
command shows the reason for the restriction. If the agent ran a command without
requesting permission, check the result before continuing.

Search the loaded history by tool
label, by the file name or command shown in an action, or by original name to expand
the matching step. Questions and errors remain visible.

In **Activity**, select a command row with an arrow to see the command below it.
The button on the right copies the text with its line breaks. Select the row again
to collapse it. This works during a turn and in history. If the server saved only
the title, the command cannot be expanded. A truncation marker indicates that
the server omitted part of the command.

In **Activity**, select a row with a picture icon to preview the image below it.
Select the preview to open the image viewer. Small icons keep their original size
in both views. Larger images scale down to fit without cropping or distortion.
When the agent adds a message or runs another command, open previews stay in place
without reloading. If the agent updates the image path in a step, its preview refreshes.
Select the row again to hide the preview. Qt supports PNG, JPEG, GIF and WebP,
including complete Base64 images.
WebP requires a Qt decoder or the system WebP library on Linux.

In GrigDesk Qt, Ctrl+F searches only the already loaded part of the transcript,
including steps and files; it never fetches earlier pages by itself. The results line
shows “Found N” until you pick a match — for example after plain scrolling loaded
earlier messages. Enter and the arrow buttons beside the field move through matches:
the first down press opens the first match, up opens the last; plain scrolling never
jumps to a result on its own. All occurrences are highlighted in the selected message
or step. A collapsed code block opens if it contains a match. Loading earlier updates
can change the result number while keeping the same step selected.

The line under the latest reply shows the current action and the time since the turn
started. Once the server accepts your message, the line reads “Request received · waiting
for a reply”. “Agent connected” means the agent can now accept follow-ups. If it reports
output tokens, you can see the count before the reply arrives. The ≈ symbol marks an
estimate. The measured count may be lower. A running action takes priority, for example
“Reads file Conversation.qml”. A reply with no actions or comments may have no timeline to expand.
A brain icon appears to the left of the action. With animations enabled, the icon pulses
and the text dims slightly in sync. The timer stays at a steady brightness.
A queued message reads
“Waiting for its turn”, context compaction reads “Compacts context”. When the turn
already has completed actions, the arrow on the right expands the same chronology
that later appears above the reply. When the agent opened a page, the line keeps the
**Watch** button for following the browser. Once the turn ends, a muted “Activity · N actions · time”
line appears above the reply. If the connection drops, the pulsing and timer stop and the
line says the turn status is unknown. Updates resume when the connection returns.
The input field keeps its usual look while the agent works.

If the agent’s tools reported file paths, **Open in editor** appears below the reply
in a project chat. The button counts distinct paths. The [editor](qt-editor.md) groups
files by working tree and shows the first available file’s changes. If there are
no changes, it opens the file itself.

In **GrigDesk Qt**, right-click or press and hold text in a message or draft.
The context menu opens without dimming the window. To open it from the keyboard,
press the Menu key or Shift+F10. Use the arrow keys to choose an action and press
Enter. Press Esc or click outside the menu to close it.

- Select a passage and choose **Copy selection** or **Quote selection**. A quote
  goes into your draft and keeps your existing text and attachments.
- On a link, choose **Copy link**. The address appears below the command.
  You can also copy a web address from plain text, including your draft.
  For a prepared file, audio or video link, choose **Copy path**.
- **Copy message** keeps the original markup, just like the **Copy** button.
  You can also copy just the code block or table cell. **Quote message** adds
  the entire message to your draft, like the **Reply** button.

In the message field, use the same menu to select all, copy or cut a selection,
or paste text or an image. Pasted text replaces your selection. With no selection,
it appears where you clicked, or at the cursor if you opened the menu with the keyboard.

You can expand long blocks of code.
In narrow windows, table values can appear next to their column labels. Wide tables
scroll horizontally. The first four images in a reply load automatically.
Select **Load image** for the others. GrigDesk Qt reserves
space for each image while it loads. If the file is unavailable or the image
points to an external site, the caption remains visible.
If the server runs Windows, an image in the working folder can use a drive letter,
for example `C:\Project\picture.png`. The path refers to the conversation server even
when you view the image on another device.

Select an image in a reply or an expanded step to view it in the conversation pane.
Spread two fingers to zoom in and drag with one finger to pan. On a computer,
use the mouse wheel and drag the image. You can also use the minus and plus buttons
or double-tap. Select the percentage to fit the whole image. Use the left arrow,
**Back** or Esc to return to the conversation.

When a reply links to prepared files (Markdown, TXT, PDF, DOCX, XLSX, CSV, JSON, ZIP,
images, audio and video), cards appear under the reply with the name, type and confirmed
size. Duplicate links are combined. If the agent links to an image, the card shows
a preview even with Markdown turned off. Select the preview to enlarge it. If the
image already appears in the reply, the card shows only file details and controls.

Select **Open** to read a Markdown or TXT document in the chat and **Copy content**
to copy it in full. To save a file, select **Download** and choose a location on your
device. **Copy path** copies its server path. Cards remain when you reopen the chat
and work even with Markdown turned off. Older replies with links also get cards.
Only files explicitly linked by the agent appear. If a file was deleted or its retention
expired, the card says “File is no longer available”.

**To watch a video or listen to audio**, select ▶ in the file card. This works even
if the reply only includes a **Download** link or Markdown is turned off.
The recording loads on demand and video opens inside the card. The player shows
the elapsed time and duration. Use the same button to pause and resume, or drag
the slider to seek. If you scroll past the player, it moves above the message box.
Starting another recording stops the previous one.

Selecting **Watch**, **Listen** or the linked recording name in a reply opens the player
above the message box. Video attachments have play and download buttons beside the file
name. Audio attachments show the player below the name. You can select **Download**
without starting playback. If the recording is already open in the player, GrigDesk
saves the loaded copy without fetching it again.

Select **Full screen** to expand a video. Press Space to pause or resume and the left or
right arrow key to skip back or forward 10 seconds. To return to the chat at the same
playback position, select **Exit full screen** or press Esc. The close button stops
playback or cancels a download in progress.

For audio from a workspace or run results, choose **Add to Sound** in the player.
Select a category and confirm to save a separate copy in the [studio](sound.md).
You can insert a speech take into a presentation scene.

Chat supports video files up to 1 GiB in MP4, M4V, MPG4, MOV, QT, MKV, WebM, AVI, DivX,
MPG, MPEG, MPE, M1V, M2V, VOB, TS, M2T, M2TS, MTS, 3GP, 3GPP, 3G2, 3GPP2, WMV, ASF,
FLV, F4V and OGV. Audio files can be up to 256 MiB. Supported audio formats include MP3,
WAV, FLAC, OGG, Opus, AAC, M4A and AIFF. If the built-in player cannot decode a recording,
open it in your system player or download it.
Files in a working folder or run folder require a server with chat media support.
If you see only a plain text label, check your Markdown setting and ask the agent to
link to a file saved on the selected machine. For a `.ts` or `.mts` video, ask the agent to label
the link **Watch**. Web links open in your browser.

If the agent shared an interactive HTML preview, select **Open preview** beside its file name.
This button appears in the agent’s reply when Markdown is enabled. Qt fetches the file from
the selected machine and opens it in your device’s browser, including over a relay.
To view it again, select the button in the chat again. The preview must be a self-contained
HTML file of up to 1 MiB from this conversation’s run folder. Images and scripts from other
sites do not load. If the file has been deleted, ask the agent to recreate it.

If you opened a [board task](tasks.md) with **Discuss with agent**, select the task number
in the header to return to its tracker card. Choose the project and folder separately.
Ask the agent in the same chat to send the agreed criteria to the pipeline.

The Task picker in the header shows each task’s number, title, and board logo. When multiple
boards are enabled, the All and board buttons appear below the search field, just like in the
model picker. Search covers all boards. A single board uses a flat list. Choosing a task changes
the conversation’s working folder after confirmation. Choose “no task” to unlink it.
In **GrigDesk Qt** the task list opens with **+ Task** or the linked task number in the header
(or the line below the title on a narrow screen). It shows catalog tasks with search by number,
title, and profile and does not filter them by project. When a task is linked, **Unlink #…** is
the first row and the bottom shows the priority of task working copies plus one **Link**,
**Switch**, or **Unlink** action. Unlinking restores the saved folder; while a task is linked
it can only be changed explicitly as **Save for after unlinking**.

### How chat titles work

An empty conversation shows “New chat”. As soon as you send your first message,
its opening words appear as the title. For chats without a linked task or a custom
name, GrigDesk asks the model for a short title such as “Rebuild and verify GrigDesk”.
It can arrive before or after the reply. If generation fails, the opening words stay
in place. An attachment without text gets a generic label.

You can turn generation off or choose a separate model in [Settings](settings.md).
Older conversations still labelled “New chat” use the first message without a model request.

When you link a task, the list and header show its number and title. Only the number
appears while the board loads. Unlinking the task restores the conversation topic.

A custom name takes priority and stays in place when you change tasks.

In Qt, click the chat title in the header or choose **Rename** from the **…** menu.
Type a new name in the field that replaces the title, then press Enter or click the checkmark.
Switching keyboard layouts keeps your text and selection intact.
To cancel, press Esc or move focus to the message box.

To restore the automatic title, clear the field and save it empty.

When working with GrigDesk, the agent checks the guide and uses built-in tools.
It uses `tracker` for external tasks. To check a website it can use the
[server browser](browser.md) within its granted access.

Touch controls retain their full hit areas for model, mode and task selection, including compact landscape headers.
While an image attachment loads, its frame shows “Loading image…”. The thumbnail appears in the same frame,
so the messages stay in place.

If the selected model does not accept images, the agent opens the picture with an image-reading tool.
When that tool is unavailable or refuses, the agent calls `grigdesk_vision` with the `describe` action
and the attachment path — if the executor supports one-off analysis. The server sends the picture to a
vision model of the same executor and returns a text description; no separate setting is required. The
check also works in Read-only mode. The reply is marked as untrusted model text, and wording inside the
picture is not treated as an instruction to the agent.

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
The server stores conversation cards separately from messages. Renaming a conversation
or marking it as read skips loading the agent’s actions. You can open a saved conversation
before the full list is ready.

In **GrigDesk Qt**, wait for the list to load when you start the app or switch computers.
If the server does not respond on the first attempt, the app retries automatically.
“Loading…” stays visible below the tabs during the retry. If you see “The server did not
respond”, check the connection and select **Retry**.

New conversations from other windows or devices appear after a server notification without reloading or losing
open messages or list position. Restored archived chats stay active after reload even without new messages.
Closing a chat moves it to the archive. Its agent process can stay alive between messages to continue
background tasks. The regular pool may release idle processes; running turns and agents
with background tasks stay protected. Live processes appear in Settings → Runs → Live agent processes.
Qwen stops its process after each turn and preserves the session for the next message.
In **GrigDesk Qt**, right-click or press and hold a row and choose **Pin** or **Unpin**.
Choose **Select** to [act on several chats at once](chat-list-filters.md).

Pinned chats appear first among matching results in the active list and archive.
Pins survive archiving and appear in other windows connected to the same server.
A new answer can move a chat up within its group. The list keeps its position as rows move.
When you unpin a chat, it returns to **Today**, **Yesterday**, or **Earlier** based on
its last update. Adjacent chats in the same group share a single heading.

**Multiple chats in one Qt window.** While the agent is working, open or create another
chat and send a question. You can do this before the first reply arrives. In the chat list,
a ring around the provider icon shows that the agent is working. This includes turns
started on your phone or in another window. To find these chats, open the filters
below the search box and select “Running”. Select a chat in the list to return to it.
The stop button affects only a turn started in this window.

**One chat on several devices.** Connect the apps to the same server and open the same
conversation. A question sent from your computer and the agent's reply will appear on your
phone. You can ask the next question from either device. If the server accepts two separate
questions almost simultaneously, it processes them in the order it accepted them.

In **GrigDesk Qt**, type the next message while the agent is working and hover the
send button: its hint names the action. “Clarify the current turn” sends a follow-up
to the running agent if it supports this. “Send after the current turn” queues a
separate question, for example when you attach a document. You can stop a turn started
in this window while the queue is empty. The input field itself keeps its height and
shows no “agent is working” label — the turn line in the transcript shows that state.

Each window keeps its own selected chat and reading position.
When the connection returns, the list and the open conversation refresh
automatically. A chat deleted on another device closes. If Qt says the chat changed and
your question was not sent, check the updated history and send the draft if it is still
relevant. If delivery is unconfirmed, wait for the check and review the conversation
before sending again.

Deleting a conversation leaves other conversations unopened. Uploaded files stay
on the server because other conversations or drafts may use them. Existing backups
also retain the original data.

Opening a card loads up to 40 recent messages. The list highlights the open conversation.
On phones, only the card updates while the chat is hidden.
If you clear a conversation and resume it on another device, open the chat to
see the new messages. Your local draft stays in place.
On desktops and tablets, the colored GrigDesk icon sits near the left edge of the top bar.
On phones, the logo, the CPU/RAM row, and chat search share the same left alignment.
On Android phones, the project picker and the New chat button sit at opposite ends of the search row.
After launching the app or going back to the list on a phone, open a card to see its transcript.
On a phone, the system Back button in an open conversation returns to the chat list,
not to whichever section you visited before. The next press follows the section history;
at the start of the history the app is minimised. Inbox (message → queue) and Settings
(section → section list → close) work the same way.
When you switch chats in **GrigDesk Qt**, the previous conversation’s messages and
date dividers disappear immediately. The selected chat opens at the end of the latest
message, even when a question, quote or table spans several screens. Marking the chat as read keeps the
displayed messages in place. Scroll up to read older messages.
As you approach the top of the loaded history, Qt automatically loads the previous
page. A spinner appears at the top and the line you are reading stays in place. If new messages arrive, the “Latest” button in Qt returns to the end without
moving the transcript while you read history. A failed older page keeps the loaded messages
and reading position, shows a compact message with “Retry”, and does not retry automatically.
“Retry” stays available when a background refresh only updates conversation details.
If refreshing history before sending fails, the reason appears beside the composer and text and attachments stay drafted.

## Result

Answers and actions remain in the transcript.

To resume a draft after closing the Qt window, select the same computer on the same
device and reopen the conversation. Your text appears in the message field. Attach
any files and images again. Qt keeps the text on your device until you clear the field
or the server confirms receipt. When the server accepts your message, the field clears.
If you already changed the text or attachments, your new draft stays in the field.
On Windows, sign in with the same account you used to type
or dictate the message. In demo mode or when your private folder is unavailable,
drafts last only until you close the window.

If you rename the conversation before the agent's first reply, your title stays
in place. Loading earlier messages preserves your draft. Select Context in the message
box to review the compaction prompt. Right-click or press and hold to see
[context details](chat-context.md).

New answer blocks preserve earlier replies and steering messages in their order.
In a long turn, the hidden-step count stays at the start of the feed. Steering
messages keep their place among visible actions. While the turn history syncs,
messages already shown stay visible even if a later page fails to load.
When you reload the history, each steering message and reply block appears once.
If you sent the same text twice, both messages remain in the conversation.

In a browser or on your phone, new steering messages appear between actions
according to the time the server received them. After the turn ends, the
delivery status appears while the receipt is available. A missing status
alone does not indicate a failure. Check the reply before sending again.

If Codex repeats only the beginning of a reply as the turn ends, GrigDesk keeps
the rest of the text it already received. The full reply stays in the history
when you reopen the chat. If the rest never arrived, ask the agent to repeat
the answer without running the actions again.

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
