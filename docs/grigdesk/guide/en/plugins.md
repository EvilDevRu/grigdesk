# Plugins

Plugins add tools and panels. System features and external installable packages are managed separately.

## Before you begin

Built-in plugins are enabled by default. If you've toggled a plugin, your saved choice takes precedence.

External packages need a trusted source and compatible version.
Official and Community describe origin, rather than a security assessment.

## What to do

1. Open Plugins. Catalog helps choose packages; Installed lists user packages.
   System plugin settings are on their relevant settings pages.
2. Choose a package/version or Install from Git with a repository and exact tag.
3. Read the prepared source, version, changes and warnings. Application needs separate confirmation.
4. A new external package without saved enabled status starts disabled. Enable it and open its declared panel.
   Incompatibilities appear in its card. Saved status for the same ID applies after confirmed installation.
5. Configure parameters and placements, then apply. Disabling a placement hides that block without disabling the plugin.
6. Review updates or rollback packages. Resolve an unknown current operation before starting another.
7. Delete a user package from Installed using the bin and confirmation, including old incompatible packages
   with installed dependencies. Separate plugin data and settings remain.

If the server exits during preparation, it checks that the workers have stopped
on the next startup before marking the job interrupted.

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

In the main GrigDesk app, built-in tool actions sit next to the controls in the right panel header.
Narrow SSH panels switch between Servers and Terminal. Database panels switch between profiles, console and queries.
SSH and Databases show project names and icons. If projects share a name, their aliases
appear before it. Catalog search accepts either the project name or its alias.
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
the open directory for uploads and downloads. In the web interface, select the pending
decision count in the SSH header to read an agent request.

Catalog searches resemble chat search. Before confirming SSH, check server address and connection tab:
the card shows the project with its icon and same tab name as SSH. Repeated connections are numbered.
Compound-command parts are separated visually; Allow approves the entire command.
Refresh precedes other actions. The plus in the header adds a server or profile.
Press the minus to hide the form and keep the draft.
Open a session from a database profile. The project, session, engine and role appear above the SQL editor.
Each tab also shows its engine and role.
When you open multiple sessions for a profile, the tabs are numbered. For an SSH tunnel, use the server label,
role and address to pick the session.
Driver in Databases opens Git installation. Updates distinguish changes in manifest and old/new entry files;
review them before applying.

### Databases in GrigDesk Qt

1. Open Databases in the right panel. Select the plus button, choose a project and driver,
   then enter the address and choose a role. Mark production databases as PROD. Select Save profile.
2. Enter the database password for a direct connection. For Via SSH, enter the database
   address as seen by the SSH server and choose a live session in the same project.
   You can also select Open SSH and sign in using a saved connection. Verify the server
   key fingerprint before accepting it. Profiles do not store passwords.
3. Open an object in the schema or run a command in the console. For PROD or read/write
   profiles, confirm the console command a second time. Closing the database leaves SSH
   open. Close SSH ends both the terminal and every database session using that tunnel.
4. Select the current database card at the top to switch connections. Choose a session
   under Open sessions, including those from other windows. For sessions started in this
   window, you can also search by database name or host and select the profile with a green
   dot. If several sessions match, choose a number. Select + in the profile row to sign in again.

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

### SSH in the separate GrigDesk Qt client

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

In Qt, the SSH request appears above the message box in the chat that requested the command.
From another chat, select the notification bell and open the request details.
Check the connection tab, user, address and full command, then choose **Allow** or **Deny**.
The decision applies once to the entire command.

You can insert a line from a reply and add terminal output to a draft. If the selection
toolbar is visible, close it with the × button to bring the switch back.
Use the main app to manage files.

## Result

An enabled compatible package connects its capabilities. Closing installation does not cancel its active job.
Panels can open common executor settings. Downloads and binary responses share the application's authenticated session.
Notifications can link to a result; system-link parameters remain until its panel is available.
Enabled packages can notify with their panel closed. Reconnection rereads missed outcomes and offers Retry on failure;
already viewed outcomes do not distract again.
Packages with background entries can resume after sign-in without opening a panel.
Startup failures offer Retry. Disabling stops window background activity; closing the panel does not.
Old notification actions stop working after disabling the package.
Missing, disabled or incompatible panel URLs explain why and link to the package card, with retry for catalog errors.
The application does not install or enable packages automatically. Panels support narrow screens.
Set panel shortcuts in Interface → Keyboard shortcuts; overrides and disabled assignments survive off/on and reinstall.
Sidebar plugin icons match built-in section sizes; menus and tool tiles use their list's size.
The selected section on the left and the open tool on the right have a coloured background.

## Limits and recovery

External packages may be absent from the base release. Their documentation stays inside each package;
agents receive the contents path for enabled plugins. Core help does not copy it.
Packages without panels receive no separate navigation item. Broken components show a reason rather than pretending readiness.

## Moving 3D to a separate package

The updated core opens 3D through `studio3d` at `/ext/studio3d`.
Old `/3d` URLs redirect with parameters preserved. Until installed, the panel links to its package card without installing it.
Settings, separate library, UUID and history keep their previous ID.
Saved enabled status applies only after confirmed installation; disabled status or an absent key leaves it disabled.

Before applying, close all old windows and tabs, including remote clients, preserving profile and IndexedDB.
Closing the panel alone is insufficient: old JavaScript could modify saved intentions after API removal.
Update core and window, manually restart the server from an external terminal and install the approved clean Git release.
A development directory is not an installable release. Open only updated clients.
3D is unavailable until installation; unknown paid requests are never repeated automatically.

Before rolling back core, remove the external package using the new core's normal installer:

1. Close clients, preserve the existence/value of `plugins.studio3d`, disable the package and manually stop the server.
2. Start the new server with the package disabled and uninstall the unloaded package normally.
   Verify successful removal/recovery and no unfinished installation, update or removal before starting old core.
3. Stop the server, restore the old release and check one built-in 3D card.
   Restore enabled status with its normal switch. An originally absent key requires a targeted prefs edit with the server stopped.

Keep the separate library, UUID, journal and unknown payments.
Never rename managed trees manually, erase installer journals or repeat submitted POSTs.
The 3D product's own documentation is inside its package.

## Related articles

[Settings](settings.md) · [Code](code.md) · [Sandboxes](sandboxes.md) · [Presentations](showcase.md)
