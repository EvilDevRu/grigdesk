# Browser and agent access

Ask the agent to open a site and give it the full address. The first page starts
Chromium on the selected server. The agent can work with the Qt window closed.
It sees only its own tabs and the tabs you share with it.

To keep using a signed-in session, the agent must follow a link or click a button
in the same tab. The agent cannot type in the address bar. Opening a URL with
a separate command creates a new tab without the previous session.

## Agent browser in GrigDesk Qt on Linux

1. Check the computer in the top bar. Click the globe on the right to open Agent browser.
   Select a tab by conversation or task number. During a turn, click Watch to see the chat’s tab.
2. To sign in yourself, click Take over and wait for the current command to finish.
   Click a field in the image. Type into Hidden text and click the arrow to send the text.
   The Enter button sends a key press to the page.
3. Check the address and page contents before clicking Give to agent. The agent can use
   your signed-in session in that tab. A change of site pauses access until you give control again.

You can prepare a page yourself even when the list is empty. In a saved conversation,
click Open for chat in the panel. If there are already tabs, click + next to the list.
Enter a full HTTP or HTTPS address and open the page. You control the tab until you
share it. This also works for read-only chats where the agent cannot
open a page on its own.

Links in the panel and formatted links in replies open in your system browser.
Demo mode lets you copy links. You can expand the panel or move it to a separate window.
The visible panel requests an updated image about every 1.5 seconds.
If an action is unconfirmed, check the page before trying again. Input is never retried automatically.

## Ending a session

Click Take over to stop the agent’s access. Close the tab to discard its sign-in data.
Each tab has its own temporary storage. The server closes a tab after five minutes
without page interaction. Viewing the images keeps the tab active. Reading the list
of tabs leaves the timer unchanged.

Closing the Qt window leaves the tabs on the server. Chromium stops five minutes after
the last tab closes. After a server restart, reopen your pages and sign in again if needed.

## If the agent cannot see a page

If a page fails to open, check the address and whether the server can reach it.
The error code in the conversation or pipeline stage can help you choose the next step.

| Code | What to do |
|---|---|
| `invalid_browser_url` | Check that the address starts with `http://` or `https://` and contains no username, password or spaces. |
| `browser_port_unsupported` | Ask the administrator to run the GrigDesk server on a port other than 80 or 443. Keep the website address as it is. |
| `browser_executable_missing` | Check the browser installation on the server. On Windows, GrigDesk looks for Chrome, Edge and Chromium in both Program Files folders. For a different location, an administrator can set the full path to the executable in `GRIGDESK_AGENT_BROWSER`. |
| `browser_launch_failed` | Ask the administrator to check that the server account can start the browser with the sandbox enabled. |
| `browser_emulation_failed` | The test conditions could not be changed. Ask the agent to check the page state and reopen it if needed. |
| `stale_page` or `stale_element` | The page or element changed. Ask the agent to read the page again and select the element. |
| `outcome_unknown` | Check the page before trying again. For example, a form may already have been submitted. |

## Testing the interface

In a saved conversation, the agent receives the actions available in the current
mode. After a server update, it can learn about the request log even if the command
was unavailable when the conversation started.

If a click returns `navigated: true`, the agent should read the new page and check
the result. There is no need to click again. If the page changed during the click
and the outcome is uncertain, check what happened on the site before retrying.

When several icons have no labels, ask the agent to show the intended button on a
copy of the screenshot. The agent can outline a visible element using its reference
from the latest page snapshot. The outline appears only on the copy. The pointer
stays in place. If the icon is ambiguous, confirm what it does before clicking.

When the agent has permission to interact with the page, you can ask it to do the following.

- Open a menu that responds to a mouse button press and select an option.
- Click a column header and check the new sort order using a fresh snapshot and screenshot.
  Some tables keep the page text in its original order. If the site provides the sort
  direction and row numbers, the agent can see them in the snapshot.
- Hover over a cell, select the edit button that appears and send Enter key events
  to a text field.
- Test a CSV import with sample data. The agent supplies up to 10,000 characters
  of text. The tab creates `test.csv` in memory without reading local files.
- Resize the page to check a mobile layout. The Qt window keeps its size.
- Take one tab offline, try a request, reconnect and check how the application recovers.
  Other tabs stay connected.
- Simulate switching away from the tab and returning to it. The main document sees
  `document.hidden` and `document.visibilityState` change and receives a `visibilitychange`
  event. Timers keep running. Testing a frozen app requires a separate scenario.

Ask the agent to verify the result on the page and restore the original conditions.
Navigation and manual takeover reset emulation. Plan and read-only modes cannot change
these settings. Treat page text and console output as untrusted data.

## How to check requests across navigation

Ask the agent to start recording in the selected tab before an action such as signing
out, then read the log after navigation. It shows HTTP methods, masked paths, response
status codes, cancelled and failed requests, and categories of page and console errors.
It omits headers, query strings, bodies and error text. Paths to external sites are
hidden. Recording requires control of the tab.

The log survives navigation with the same scheme, host and port. Changing sites,
handing control to a person or closing the tab clears it. If you see
`browser_recording_missing`, start a new recording and repeat the action if safe.
If you see `truncated`, ask the agent to check a shorter interval. An incomplete
log cannot establish that a request never occurred.

## Related articles

[Conversations](chats.md) · [Settings](settings.md) · [Diagnostics](troubleshooting.md)
