# Plugins

Choose Plugins in Settings. The Installed tab lists built-in modules and
separately installed packages. Search by name or identifier.

In a wide window, each external plugin shows its icon next to its name, even
when disabled. A puzzle piece appears while the icon loads or if it is unavailable.
Check the label below the name to see whether the plugin is enabled.

## Before you begin

Built-in plugins are enabled by default. If you have changed a switch, the saved
setting applies. Only install external packages from trusted sources.
Installation changes files on the selected server. Installing from Git requires a Linux
or macOS server. On Windows, you can configure built-in plugins.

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
- SSH needs a configured connection and an open session. Enable Agent commands to make it
  available to agents in all chats. Agents see the project, label, role, session ID and
  whether confirmations are skipped. If the label and role match more than one session,
  the tool returns `ambiguous_session` and the agent chooses by ID. Each session has
  its own confirmation setting.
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
Check the address before entering your password.

If the fingerprint check or SSH connection fails, check the address and whether the server
is reachable, then try signing in again. Other GrigDesk sections remain available.

If the terminal channel drops while the session is live, choose Reconnect.
If the session has ended, choose Back to list and select another session or sign in again.

Catalog searches resemble chat search. An [SSH request in chat](chats.md) shows the user,
address and port, project and tab name from the SSH panel. Repeated connections are numbered.

### External panels in Qt

The plugin, server and client must support the same panel API. For example,
Studio3D with an API 1 web panel can appear in the installed plugins list,
but that version cannot open the model editor in Qt. There is no built-in 3D editor.
Check the version in the plugin details and the requirements in its documentation.

### Databases in GrigDesk Qt

Open Databases in the right panel. Profiles and open sessions are grouped by project.
The current chat project appears first if it has connections. Projects that share a name
show their IDs before the name. Select a heading to collapse or expand its group.
Search temporarily expands matching groups.

1. Select a saved profile or use the plus next to the search field to create one.
   Choose a project and driver, fill in the connection details and choose a role.
   Mark production databases as PROD. Select Save profile.
2. On the General tab, enter the host, port, database name and username. For an SSH
   connection, select Via SSH on the SSH tunnel tab. Use the database address as seen
   by the SSH server. Select the pencil to edit a profile.
3. At SSH sign-in, choose a live tunnel for this project by label, role and address
   or select Open SSH. Verify the server key fingerprint before accepting it.
   Test tunnel checks that the database port is reachable without a database password.
4. Enter the password and press Enter or select Connect. If your driver supports
   Test connection, you can check your credentials first. The test connection closes
   immediately. Enter the password again to sign in. Profiles do not store passwords.

**Tables and SQL.** In a wide window the object tree appears on the left. In a narrow
window select Back to return to the list. Use search to find an object or pin it
at the top. For key stores, choose Command.

- Select a table or view to open its own tab. Returning to a tab restores the result,
  selection, search and scroll position. Refreshing the tree reloads only the object list.
- Properties shows columns, indexes, foreign keys and DDL depending on the driver.
  In Diagram, select a related table to open its data.
- Open in SQL copies the preview query and its result to a new tab. Drag the divider
  below the editor to resize it. Select Run or press Ctrl+Enter. Enter adds a line.
  For PROD and read/write profiles, review your query and select Run once.
- Find in result and sorting apply to the loaded page. To filter on the server,
  enter a condition without the WHERE keyword and select Apply WHERE. If the database
  rejects the filter, correct it in place. The previous page stays visible. Change
  the page size or use the arrows at the bottom to fetch another page. Without
  ordering in the query, row order can change between pages.
- Switch between Grid and Text without rerunning the query. Select a cell to inspect
  its value or the full row. JSON has raw and formatted views. Press F4 to hide or
  reopen the value panel. The CSV button copies visible rows.
- With the built-in MySQL driver and a read/write profile, open a base table with
  a primary key made of character or integer columns (binary, UUID and date keys
  are not supported) and no WHERE clause. With an active WHERE clause or for a view
  the edit button stays disabled with an explanation. Select a cell and choose
  Edit cell. Enter a value
  for a non-key text, integer or decimal field, or select NULL if allowed. Choose
  Preview change, review the SQL and parameters, then select Save and refresh.
  If the key or original value has changed, check the refreshed row.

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

**Agent access** starts off. A read-only session is required. For PROD use a separate
account with access limited to the data you need.

1. Turn on Agent access at the bottom. Choose a chat with a working folder in this
   project or a chat for one of its tasks. Grant access for 15 minutes or until the database
   session closes. You can limit access to the current turn while the agent is working.
2. By default, the agent can only request the schema provided by the driver. For Redis
   this reveals key names. To allow requests for rows or values, turn on Read data.
   Confirm the grant. SSH commands require separate permission. Agents cannot write.
3. Open Agent request. Verify the chat, connection, query and parameters. Select Run once
   for each read or schema request, even in automatic mode.
4. In the preview, select column headings and choose Share or Withhold. No columns start
   selected. The agent receives those fields for every displayed row, including whole nested values.

Changing Read data keeps the original deadline, cancels pending requests and prevents
unreleased results from being shared. Hiding the panel keeps access active. Select
the shield in the window header to return to a pending request. Reopening the preview
clears the column selection. Turn off Agent access or select Revoke to stop access
immediately. Revoke the current grant before switching chats.

On an older server with only a Set up button, a grant allows both schema and read requests.
In demo mode select Show sample request after granting access to try both steps offline.

### SSH in GrigDesk Qt

The SSH panel in the [Qt client](installation.md) has two tabs below the search field.

- **Servers** lists saved connections by project, with the current chat's project first.
  Select a project name to collapse or expand its group. If servers share a name,
  compare roles and addresses. Select a server row to sign in.
- **Sessions** lists open sessions and their start times. Select a row to resume a terminal
  without a password.

Search by project, server name, role or address. Each tab shows how many entries match.
The search stays in place when you switch tabs. Search reveals matches in collapsed groups.
Clear the field to restore the previous view.

On the Servers tab, a green terminal icon means a session is already open.
If several sessions match, choose a number from the list. Select All servers to return to
the project groups. Use + in the row to start another session or + in the header to add a server.
Switching to Sessions during a host key check cancels the check.

In a narrow panel, select **SSH servers** or **Open sessions** above the terminal
to return to the previous tab with the search cleared. A wide panel shows the list
next to the terminal. Switching tabs keeps sessions open.

**Agent commands.** Check the username and address above the terminal. Both switches below
the terminal apply to the selected session only and affect agents in **all chats**.

1. Turn on **Agent commands**. A shield in the terminal header and session list means
   you review each command, even in automatic chat mode.
2. To let agents work unattended, turn on **Skip confirmations**. A lightning bolt replaces
   the shield. Any new command from an agent in any chat runs immediately with the SSH user's
   permissions. Use this setting only where you are comfortable granting those permissions.
3. To review each command again, turn off **Skip confirmations**. Changing the mode cancels
   requests awaiting a decision. Turn off **Agent commands** to revoke access entirely
   and reset the second switch.

Closing the panel keeps both settings. Every new session starts with both switches off,
even on the same server. If the server does not yet support the second switch, only
**Agent commands** appears.

When confirmation is required, the SSH request appears in the chat that requested the command.
From another chat, select the notification bell and choose **Review command**.
Check the connection and read the full command. The address and buttons stay in place
as you scroll through the code. Choose **Allow once** (**Allow** on a narrow card)
or **Deny**. The decision applies to the entire command.

You can insert a line from a reply and add terminal output to a draft.
If you haven't selected a terminal yet, the panel clears the search and shows all open sessions.
If there are no open sessions, select a server and sign in.
If the selection toolbar is visible, close it with the × button to bring the switches back.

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
