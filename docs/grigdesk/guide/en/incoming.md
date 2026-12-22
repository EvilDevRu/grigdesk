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

Pending / History tabs preserve filters. Channels expands connection and intake settings.
Initial loading reserves tab and search positions so the loaded queue does not shift them.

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

The material receives an explicit decision; created tasks are available for evaluation and launch.
The To review count includes all items with unresolved messages, including items
still in the quiet window and items outside the current page.

## Limits and recovery

If GrigDesk Qt loses its connection during a write, the operation ends with a warning.
The client does not retry it automatically. Telegram reloads its data when the connection returns.
If the connection drops while creating a task, the open card blocks another attempt.
Check the tracker before submitting the task again.

Source state, card processing and operation delivery are independent.
A connection lost after sending does not prove failure: check the destination before retrying.
Disabling a rule does not remove materials already received.

## Related articles

[Tasks](tasks.md) · [Projects](projects.md) · [Pipelines](pipelines.md)
