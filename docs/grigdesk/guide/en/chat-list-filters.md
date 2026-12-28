# Chat list filters

On Android, the Active / Archive switch and state buttons are compact.
The filter fields are the same height as the search field.
In the two-row desktop and tablet layout, search and the new chat button line up
with the conversation title. The switch and filter icon line up with the model selector.
Both headers stay in place as you scroll the list or the conversation.
The filters panel opens below the switch and filter icon.
In GrigDesk Qt, the search field fills the first row up to the New chat button (+).
As you type, a ring replaces the magnifying glass and “Searching…” appears below the tabs.
If nothing matches, you’ll see “No results”. Select the × on the right of the field
to clear the search and keep your filters. You can do this while the search is running.
The list updates automatically. If it fails to load, select Retry below the list.
When you select a project, its name appears between the separator and the tabs.

The chat list shows active conversations; the archive is switched by the compact
"Active / Archive" segment next to the search field. In the full list, the number
of archived conversations appears beside "Archive". The counter is hidden
when the archive is empty or a project is selected. The filters icon sits
immediately after the tabs.

Select the double check mark “Mark all as read” to the right of the funnel to mark
replies as read across all projects, including archived chats. This also covers chats
hidden by search or filters. Questions and approval requests still await your response.

## Select multiple chats in GrigDesk Qt

Right-click a chat or press and hold its row on a touch screen. The compact menu shows the project
and model, when available, under the chat title. You can pin or unpin the chat,
mark it as read or unread, archive, restore or delete it without opening the conversation.

1. Choose **Select**. Click other rows to add them to the selection. Click again to deselect.
   You can also start with Ctrl+click. Shift+click adds a range from the last row you selected.
2. Check the count above the list. The circled check mark selects all **currently loaded**
   chats matching your filters. To include the next page, choose **Load more** and click
   the check mark again.
3. Choose **Actions** or right-click a selected row. The menu widens slightly for multiple
   chats and shows the total at the top. If an action affects only some of them, a number
   next to it shows how many. For example, if one of three chats is already pinned, **Pin** shows **2**.
   Right-clicking an unselected row opens a menu for that chat alone.

Review the names before deleting. One confirmation starts deleting messages and drafts.
You cannot undo deletion. Choose **Archive** to keep the history. Archive, Restore and
Delete skip busy chats and keep them selected. When some chats are busy, the number
next to the action shows how many are available. Restoring an open chat keeps it on screen.
If another operation prevents you from confirming deletion, Qt shows a message and
keeps your selection so you can try again.

Press Esc once to close the menu or confirmation. Press it again or click the × next to
the count to clear the selection. Changing the project,
filter or search text also clears it. Click the square stop button to stop after the current
chat. Completed changes stay in effect. If you stop the operation or some actions fail,
check the remaining selection before trying again.

## Project

Choose a project in the rail on the left. GrigDesk Qt marks the selected project
with a short coloured bar to the left of its icon. The web app highlights the icon's
background. The tooltip shows the project name.
On Android phones, tap the project icon to the left
of search and the new chat button to see project icons and names. Other compact layouts
show the project name in the "Chat project" selector above search.
Use the top list icon or "All chats" in the selector to return
to the full list. "No project" shows chats without a project. The search field, open
conversation and its working folder stay in place.

A small ring spins in the lower right corner of the project icon while an agent
is working or compacting context in any chat in the project. A blue dot marks
unread replies. If an agent needs your reply or approval, the dot turns yellow
and pulses. The dot appears inside the ring while work is in progress and on its
own when work ends. With reduced motion enabled, both indicators stay still.

The tooltip and project menu list all current states. To find the conversation,
select the project and turn on “Working”, “Unread” or “Awaiting reply”.
The “All chats” indicator covers the whole tab. “No project” covers conversations
without a project. Active and Archive show their own status. Search and filters
do not affect the indicators.

On Android phones, tap "New project" at the bottom of the menu. In other layouts,
use the plus at the bottom of the rail or next to the text selector. In the dialog,
enter a name to generate the ID automatically. On phones,
the dialog fills the screen. "Cancel" and "Create project" are in the footer.
Cancel and Close ask for confirmation if you have edited the draft. Once created,
the project appears in the project picker.

The rail and the "Chat project" selector show active projects. Search, the chat
archive, and other filters apply within the selected project. Archiving or deleting
the selected project returns the list to "All chats" and keeps the current conversation
open. If the catalog fails to load, the selection is kept and you can retry.
The choice is remembered for this connection.

Creating a chat with a project filter selects that project in the header and uses
its main repository. “No project” uses the user's home folder.
“All chats” uses your usual new-chat settings.

## Filters

The funnel button expands a panel under the list header. The search field stays in place.
The button has no visible text label;
hover to see the "Chat filters" tooltip. The number beside the funnel shows how many
filters are active:

- **State** — the "Unread", "Awaiting reply", and "Working" buttons.
  Selected buttons are highlighted; press again to turn off their filters.
- **Task** — a B24 task number, or the "With task" / "Without task" modes.
  A typed number takes priority over the mode.
- **Executor** — one of the executors from the live catalog; "Any" removes this restriction.
- **Freshness** — last 24 hours, last 7 days, last 30 days.

Fields appear in pairs and stack in a narrow panel. The "Reset filters" arrow button
sits at the top beside the state label and becomes available after selecting a filter.
It clears the filters in the panel and keeps the selected project. When the panel is closed, active filters appear as chips below
the "Filters" button: the cross removes one filter. The open panel does not duplicate
the selection with chips. On every screen, the button shows only its funnel and active
filter counter. An empty result also offers a reset.
Filter selection and the Active / Archive scope are remembered between visits.
Chat search works together with filters. If the server does not support filters
yet, the button is hidden and saved filters are not applied — the list works
as before. If the server is rolled back while the window is open, a rejected request
triggers a compatibility check and restores the regular list. If the network is
unavailable, the error remains visible with a retry action. After reconnecting, the current results refresh automatically. Returning to a
previously opened project or filter refreshes that selection while keeping the
loaded depth and scroll position.

The server applies the filters, so "Show more" loads exactly the filtered chats.
Creating a chat returns to the active list and clears the filters in the panel.
In GrigDesk Qt, if All chats is already open with no filters or search, the new chat
appears as soon as the server confirms it. The list stays visible and the Active count
increases by one. Pinned chats and chats waiting for your reply stay above the new chat.
“Show more” picks up where you left off.
If you selected a project or entered a search, Qt clears both when you create a chat.
The web app keeps your selected project and search text. A search may hide the new row.
Sending a message moves the conversation up in All chats and in its project.
A draft updates the preview and keeps the conversation in place. New questions
and run starts and completions update the state filters in connected windows.
If an update fails, existing rows remain and the retry action reloads the same selection.
