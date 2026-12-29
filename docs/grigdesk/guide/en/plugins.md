# Plugins

Choose Plugins in Settings. The Installed tab lists built-in modules and
separately installed packages. Search by name or identifier.

## Before you begin

Built-in plugins are enabled by default. If you have changed a switch, the saved
setting applies. Only install external packages from trusted sources.
Installation changes files on the selected server.

## What to do

1. Select an installed plugin and check its switch and settings. If it has
   placements, you can turn them off individually. Save your changes.
   A message on the card tells you if you need to restart the server.
2. To install a new package, select it in Catalog. You can also choose Install from Git.
   Supply an HTTPS or SSH URL without a password that your server can access,
   then select Find versions.
3. Choose a version and check the repository URL and commit. Select Prepare.
   The server downloads the package and prepares its dependencies.
4. Select Review and install. Check the source, version, changes and warnings.
   Confirm or cancel installation.
5. Return to Plugins to check progress. When the job finishes, refresh the list
   and check the package switch. A new external plugin is off by default unless
   a previous setting for that identifier still applies.
6. To change versions, open Details for the installed package.
   Resolve any local changes on the server before updating.

## Other working tools

On Android tablets, an icon on the right rail opens the tool below the top bar.
When the keyboard is open, the panel fits above it and you can swipe the rails
without visible scrollbars.

- Terminal opens a shell on the selected machine. Check folder and target: commands run as the server user.
- SSH needs a configured connection and open live session. Enable Agent commands to expose it to every conversation,
  independently of project or working folder. Agents choose by project, label, role and session ID;
  IDs distinguish identical names. Each command needs human confirmation even in automatic chat mode.
- Databases need an appropriate installed driver and connection. For agent access, explicitly choose a project
  through the conversation folder button; task chats use their trusted project. Sessions need separate admission.
  Inspect the schema and verify queries/results. Supervised agent requests have their own confirmation;
  missing access does not mean an empty database.
- Documents open from supported conversation/file links within the source's permitted area.
  Check machine, file and working folder if unavailable; a link does not grant access to unrelated files.

Use the right panel header to expand a tool across the workspace.
On a computer you can also detach the tool into a separate window and dock it again.
SSH and Databases show project names and icons. Search by project name or ID.
The SSH terminal header shows the current session's project, role and address.
Select a server row to sign in or return to its single live session. If several sessions
are open, choose a tab in the dialog. Use the plus next to a server or New session in the
dialog to sign in again. Check the address before entering your password.
A robot icon next to a server means at least one of its live sessions is available
to agents. In the session picker and on terminal tabs, the icon marks the specific
session with agent access enabled.

If the fingerprint check or SSH connection fails, check the address and whether the server
is reachable, then try signing in again. Other GrigDesk sections remain available.

If the terminal channel drops while the session is live, choose Restore terminal.
If the session has ended, choose Reconnect or select another tab. Session files uses
the open directory for uploads and downloads.

Catalog searches resemble chat search. An [SSH request in chat](chats.md) shows the user,
address and port, project and tab name from the SSH panel. Repeated connections are numbered.

### Databases in GrigDesk Qt

Open Databases in the right panel. Profiles and open sessions are grouped by project.
The current chat project appears first if it has connections. Projects that share a name
show their IDs before the name. Select a heading to collapse or expand its group.
Search temporarily expands matching groups.

1. Select a saved profile or use the plus next to the search field to create one.
   Choose a project and driver, fill in the connection details and choose a role.
   Mark production databases as PROD. Select Save profile.
2. For a direct connection, enter just the password and press Enter or select Connect.
   Use the pencil to edit the host, port, database name or username.
   Profiles do not store passwords.
3. For Via SSH, set the database address as seen by the SSH server in the profile.
   At sign-in, choose a live tunnel for this project by label, role and address
   or select Open SSH. Verify the server key fingerprint before accepting it.

**Queries and tables.** A wide panel or detached window shows the table list to the left
of the editor. In a narrow panel, select a table or choose SQL above the list.
Use Back to return to the list. For keys, choose Command.

- Select Data or Structure. Edit the preview query directly above the result.
  If you entered your own text, selecting another table keeps it. Use the curved arrow
  next to SQL to replace it with the preview query.
- Select Run or press Ctrl+Enter. For PROD and read/write profiles, review the text
  and select Run once. Enter inserts a new line.
- Drag the divider below the editor to resize it. Find in result filters the rows
  already loaded. In a short window, select the magnifying glass to search.
- In a wide panel, Refresh in the header reloads the table list. It keeps the text
  and result without running the query again.

**Switching databases.** Select the current database card at the top and choose a session
in the relevant project. Sessions from other windows are included. For sessions started
in this window, you can also search by database name or host and select the profile with
a green dot. If several sessions match, choose a number. Select + in the profile row
to sign in again. Switching sessions clears the editor. Closing the database leaves SSH
open. Close SSH ends both the terminal and every database session using that tunnel.

If a driver is missing, open Database drivers → Install from Git… and enter the repository URL
and a stable version. Check the commit, changed files and warnings before applying.
Install only trusted drivers. The driver receives the database password. Restart the server
manually to load the installed code.

**Agent access** starts off. For PROD use a separate account with read access limited
to the data you need. Choose a read-only profile.

1. In the database session select Set up. Choose a chat with a working folder in this
   project or a chat for one of its tasks. Grant access for 15 minutes or until the database
   session closes. You can limit access to the current turn while the agent is working.
2. Select Allow requests. The agent sees the label, role and engine. SSH commands require
   a separate permission. This grant does not allow writes.
3. Open Agent request. Verify the chat, connection, query and parameters. Select Run once
   for each read or schema request, even in automatic mode.
4. In the preview, select column headings and choose Share or Withhold. No columns start
   selected. The agent receives those fields for every displayed row, including whole nested values.

Hiding the panel keeps access active. Select the shield in the window header to return
to a pending request. Reopening the preview clears the column selection.
Select Revoke to stop access immediately.
In demo mode select Show sample request after granting access to try both steps offline.

### SSH in GrigDesk Qt

In the [Qt client](installation.md), open sessions appear at the top. Each project below
shows its server count. Select a project name to collapse or expand the group. Open sessions
stay available. Search by project, server name, role or address to see matches even in
collapsed groups. Clear the search to restore the previous view.

If servers share a name, compare their roles and addresses. In a narrow list, the address
appears below the name. Select a server and sign in. You can switch servers
while the key check is running. The terminal opens after sign-in. In a narrow panel,
select **SSH servers** above the terminal to see the full list again. Switching keeps
your sessions open. A wide panel shows the list next to the terminal.

To resume without a password, select a session at the top of the list or a server
with a green terminal icon. If several sessions match, choose a number. Select All servers
to go back to the full list. Select + in the server row to start another session.
Use the + button in the header to add a server.

Turn on **Agent commands** below the terminal to let agents in all chats request
commands in the selected session. A shield in the terminal header and the session list marks sessions
with access enabled. Turn the switch off to revoke access. Closing the panel keeps
access active. Each new session starts with access off.

In Qt, the SSH request appears in the chat that requested the command.
From another chat, select the notification bell and choose **Review command**.
Check the connection and read the full command. The address and buttons stay in place
as you scroll through the code. Choose **Allow once** (**Allow** on a narrow card)
or **Deny**. The decision applies to the entire command.

You can insert a line from a reply and add terminal output to a draft. If the selection
toolbar is visible, close it with the × button to bring the switch back.
Use the main app to manage files.

## Result

Qt provides built-in screens and settings supplied by the server.
External packages can add server operations and agent tools. They ship their own
documentation. After you enable a plugin, the agent receives the path to its
documentation index when one is available.

## Limits and recovery

Qt does not run web panels or background scripts from the previous client.
Packages that relied on those panels do not gain menu entries in Qt when
you install their server components.

Closing Settings leaves active jobs running on the server. If the connection drops,
refresh the list and check the job status before trying again. If the catalog is out
of date, check the server connection to the package source.

## Related articles

[Settings](settings.md) · [Code](code.md) · [Sandboxes](sandboxes.md) · [Presentations](showcase.md)
