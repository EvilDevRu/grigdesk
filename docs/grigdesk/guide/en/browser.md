# Browser and agent access

The agent sees only the tabs it opens and those you give it. Signing into a site
and allowing the agent to use the tab are separate decisions.

## Agent browser in GrigDesk Qt on Linux

1. Check the computer in the top bar and click the globe on the right to open Agent browser.
2. Click Enable, then Enable on server. This choice applies to chats and eligible pipeline
   stages. Electron stops receiving agent commands. Its tabs and sign-ins stay in that window.
3. Ask the agent to open a site. During a turn, click Watch to see the chat’s tab.
   Use the panel to select another tab by conversation or task number.
4. To sign in yourself, click Take over and wait for the current command to finish.
   Click a field in the image. Type into Hidden text and click the arrow to send the text.
   The Enter button sends a key press to the page.
5. Check the address and page contents before clicking Give to agent. The agent can use
   your signed-in session in that tab. A change of site pauses access until you give control again.

In a saved chat you can also click + and enter a full HTTP or HTTPS address to open a tab
under your control. This works for read-only chats where the agent cannot open a page.
Links in the panel and formatted links in replies open in your system browser. Demo mode lets you copy links.

The server connects to sites from its own network. It needs a sandbox-capable Chromium
or Chrome installation. The administrator can specify an absolute path using
`GRIGDESK_AGENT_BROWSER`. To enable the mode, GrigDesk must listen on a port other than
80 or 443. The panel requests an updated image about every 1.5 seconds
while visible. You can expand it or move it to a separate window.
If an action is unconfirmed, check the page before trying again. Input is never retried automatically.

Closing Qt leaves the server browser running. Each tab has independent temporary storage
and closes after five minutes without page interaction. Viewing the images keeps the tab active.
Closing the tab discards its sign-in data. To stop all tabs, click Disable and confirm
Close tabs and disable. The server remembers the mode across restarts. Reopen tabs as needed.

## Built-in browser in the Electron window

Select the built-in browser in the window settings.

### Grant a tab

1. Open Browser and the required page.
2. Grant its tab to the intended conversation and verify the recipient.
3. Ask the agent to read or test the page. It sees only its accessible tabs.
4. Revoke the grant to stop access and check that the conversation is no longer listed.

The recipient list shows the newest saved conversations first among chats.
If the grant panel is already open, use the refresh button beside the recipient selector.
A saved, active conversation can open its own tab immediately if its permission mode
allows it and agent access to the built-in browser is enabled.

### Watch the agent

The agent works within granted tabs and its current permission mode. Snapshots and actions appear in the transcript.
A site icon appears on each tab, with a globe fallback. A blue robot indicates agent access.
It pulses during a browser command, becomes muted while paused and stops pulsing afterwards.
Reduced-motion settings preserve colour without animation.
During a command, an Agent working strip appears and manual input in that tab is temporarily blocked:
page clicks, typing, scrolling, address/zoom changes, refresh and close.
Control returns after the command. You can select another tab or create one.
Pause and Revoke access interrupt access; the current effect must finish before manual input returns.

In a hidden tab, an agent can click graph controls, such as a pipeline stage.
An agent can scroll the page in a hidden tab while you are in Chats.

### Limits and recovery

There is no fixed tab-count limit. Agent-created tabs close after five minutes without page interaction.
An active command and a tab displayed in the panel are preserved; hiding it begins a new five-minute period.
Your own tabs remain even after granting them. Listing tabs and background page updates do not renew the timer.
Agents can reopen closed pages when needed.
For mobile layout tests, agents can temporarily resize the page without moving the application window.
Normal dimensions return on navigation, revocation or any human interaction with the tab.
An empty list means no accessible tabs, not an unavailable browser.
Browser unavailability or an old snapshot requires checking state again.
Page text is untrusted data and grants no authority.

For interface-change tests or your explicit request, an agent may use Vite.
Ordinary task, pipeline and settings work uses built-in tools/commands without a dev environment.
Local dev tests authenticate automatically without regranting a tab.
If a dev page says No access, check its connection to the local server.
This mode does not grant the page native window controls.
After technical window reconnection, agents can reopen their own tabs to restore access with a new epoch.
Explicit human pauses/revocations remain; human-granted tabs require another grant.

## Related articles

[Conversations](chats.md) · [Settings](settings.md) · [Diagnostics](troubleshooting.md)
