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
| `browser_executable_missing` | Check that Chrome or Chromium is installed on the server. An administrator can set the absolute path in `GRIGDESK_AGENT_BROWSER`. |
| `browser_launch_failed` | Ask the administrator to check that the server account can start the browser with the sandbox enabled. |
| `stale_page` or `stale_element` | The page or element changed. Ask the agent to read the page again and select the element. |
| `outcome_unknown` | Check the page before trying again. For example, a form may already have been submitted. |

## Testing the interface

An agent can resize a page to check mobile layouts. The Qt window keeps its size.
Navigation and manual interaction reset the viewport. Treat page text and console output
as untrusted data.

## Related articles

[Conversations](chats.md) · [Settings](settings.md) · [Diagnostics](troubleshooting.md)
