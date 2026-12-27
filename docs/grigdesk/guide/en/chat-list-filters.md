# Chat list filters

On Android, the Active / Archive switch and state buttons are compact.
The filter fields are the same height as the search field.
In the two-row desktop and tablet layout, search and the new chat button line up
with the conversation title. The switch and filter icon line up with the model selector.
Both headers stay in place as you scroll the list or the conversation.
The filters panel opens below the switch and filter icon.
In GrigDesk Qt the list search field takes the first row instead of the “Chats” title,
next to the refresh and new chat buttons. The selected project name appears
in its own row between the separator and the tabs; without a project that row is absent.

The chat list shows active conversations; the archive is switched by the compact
"Active / Archive" segment next to the search field. In the full list, the number
of archived conversations appears beside "Archive". The counter is hidden
when the archive is empty or a project is selected. The filters icon sits
immediately after the tabs.

Select the double check mark “Mark all as read” to the right of the funnel to mark
replies as read across all projects, including archived chats. This also covers chats
hidden by search or filters. Questions and approval requests still await your response.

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
The selected project and search text are preserved. A search may hide the new row.
Sending a message moves the conversation up in All chats and in its project.
A draft updates the preview and keeps the conversation in place. New questions
and run starts and completions update the state filters in connected windows.
If an update fails, existing rows remain and the retry action reloads the same selection.
