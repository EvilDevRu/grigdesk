# Inbox, Telegram and GitHub

The inbox collects materials from configured sources and helps turn them into tasks.
On narrow screens, long task links and channel-setting labels wrap; selected-conversation actions stay at the bottom.

## Before you begin

Connect a source and configure project rules. Telegram and GitHub have separate authentication,
network availability and settings.

## What to do

1. Open the source or shared Inbox queue.
2. Select a card, read the original material and discussion, and use search and status filters.
3. Check the proposed task and project. Answer clarifications; split independent topics into tasks.
4. Confirm the proposed action. Track message processing separately from the resulting task.
5. Restore failed source access in settings and retry the specific failed action.

## Inbox in GrigDesk Qt

Open **Inbox** to review requests from Telegram and GitHub Issues.
Use **Telegram** to configure the bot, manage rules or read a specific chat or topic.
Demo mode is read-only.

1. Under **To review**, open **All chats** below the search field. Choose a Telegram
   chat or topic, or select **GitHub**. The list includes sources from loaded requests
   on both tabs. Chats and topics with the same name share one entry.
   Search by request title, source, channel or project within that group. The selection
   carries over to **History**. Choose **All chats** to clear the filter.
   Tab counts include all loaded requests before filtering. A warning appears if only
   part of the queue is available.
2. Open a request. In a wide window the conversation appears on the right. In a narrow
   window the back arrow returns to the list with your search intact. When a model is
   reviewing the request, an indicator appears above the conversation.
3. All messages without a decision are selected initially. Keep only the messages that
   belong in one task. Add notes about attachments if needed.
4. Choose **Create task** or **Skip** and confirm. If other messages still need a decision,
   the list shows how many are left.
5. Once every message has a decision, the request moves to **History**. To review a skipped
   message again, choose **Reopen** below it. Existing tasks are preserved.

Select the messages for one task and choose **Create task**. If several boards
are available, choose a board in the dialog, select a project if needed and confirm.
Your choice applies to this task only. The project and assignee from the channel
rule apply only to the primary board. With one available board, there is no board
selection step. If the board rejects the task fields, choose **Create task** again
to specify a project on boards that support projects.

## GitHub Issues

1. Open **Tools → GitHub**. If the repository is disconnected, select **Connect GitHub**.
   Enter the owner, repository name and token in settings. The GrigDesk server needs
   a public HTTPS webhook URL. If the page reports a webhook URL problem, ask the
   administrator to check `GRIGDESK_GITHUB_WEBHOOK_BASE_URL`. Issues must be enabled
   in the repository. Demo mode is read-only.
2. Close settings. Wait for **Connected** next to the repository name. If confirmation
   takes too long, check that GitHub can reach the webhook URL. Use the gear next to
   the status to reopen connection settings.
3. Under **Issue rule**, select a GrigDesk project and a task type, then select
   **Save rule**. When **Rule saved** appears, select **Enable intake** at the top
   of the page and confirm.

If another window changed the rule, GrigDesk shows the current project and task type.
Review them and confirm your choice again. If the client asks you to update the server
to save the rule, update it and reopen GitHub.
If the selected project was deleted, choose another project. If the page refresh
fails after saving, select **Refresh** to reload the confirmed rule.

Press **F1** on the GitHub page in GrigDesk Qt to open this section of the guide.
The heading **Issue intake is on** confirms the setup. To check delivery, wait for
someone to open a new issue in this repository. **Recent issues** shows up to five
of the latest GitHub cards. Select a row to open the card in Inbox. Reviewed cards
open in History. If the card has moved off the first page of the list, GrigDesk
reports that the queue has changed.

**To review** counts pending cards across the entire GitHub queue. If only part of
the queue loads, a warning replaces the count. Select **Open Inbox** to see more
cards with the GitHub filter already selected.

Only new issues from one repository enter Inbox. Comments, edits and pull requests are
excluded. **Pause intake** keeps the connection and existing cards.
Issues opened before activation or during a pause stay excluded. If intake status is
unavailable, check that Inbox is enabled in plugin settings and refresh the GitHub page.

## Telegram in GrigDesk Qt

After connecting to the server, open Telegram from Tools. Demo mode lets you explore the page
and fill in a rule without saving changes.

1. Under **Bot and controls**, connect the bot using a token from @BotFather.
   Send the bot a message in the chat you want to add, then refresh the list.
2. Open **Chats and topics**. Select a chat or expand a forum and select a topic.
   If the chat is missing, choose **Add rule** and enter its public username.
   When vertical space is limited, use **+** to the right of the search field.
3. Choose a GrigDesk project, check the task settings and click **Save rule**.
   The chat rule applies to every topic without its own rule. Grant **Agent search**
   separately after saving if you want agents to search the conversation.
4. Turn on **Inbox intake** under **Bot and controls**. Only new messages enter the queue.
   You can pause intake and leave the bot connected.
5. Click **Open in Inbox** in the conversation. Select the messages that belong together
   and choose **Create task** or **Skip**. The remaining messages stay in the queue.
   Choose **Reopen** to return a skipped message to the queue.

To control GrigDesk from Telegram, message the bot privately. Under **GrigDesk controls**,
choose that private chat, click **Request code** and enter the six digits. This step
is optional for Inbox intake.

On narrow screens, open the rule from the conversation header. **Back** returns to the
conversation, then to the list. If the conversation asks for an update, upgrade the
GrigDesk server along with the client.

## Result

The confirmation shows the task number and board. If the board cannot accept files,
the description includes the attachment analysis. Share the originals separately if needed.

Open the [new task](tasks.md) to discuss it with an agent or send it to the pipeline.
The To review count includes all items with unresolved messages, including items
still in the quiet window and items outside the current page.

## Limits and recovery

If no boards are available, check your tracker connection and whether it supports task creation.
If the connection changes during processing, refresh the inbox and choose the board again.

If GrigDesk Qt loses its connection during a write, the operation ends with a warning.
The client does not retry it automatically. The current section reloads when the connection returns.
If the connection drops while creating a task, the open card blocks another attempt.
Check the tracker before submitting the task again.

Source state, card processing and operation delivery are independent.
A connection lost after sending does not prove failure: check the destination before retrying.
Disabling a rule does not remove materials already received.

## Related articles

[Tasks](tasks.md) · [Projects](projects.md) · [Pipelines](pipelines.md)
