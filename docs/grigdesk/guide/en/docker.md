# Docker

Docker shows the local daemon through its Unix socket; it does not switch remote Docker hosts.
Open it from the right rail or Ctrl+Shift+6.

## Before you begin

The plugin is enabled by default. Configure server access to Docker.
Check the selected environment: actions affect a real daemon.

## What to do

1. Open Docker and refresh the local daemon's state.
2. Find a container and open details, logs and related resources.
3. Select a specific container for start, stop or restart and read the proposed action.
4. Before removing containers, images or volumes, check the list and warnings and confirm only the intended scope.
5. Refresh after the operation and use the daemon's stated reason if it fails.

Compose-group actions affect the entire project even if filters hide some rows.
Search matches names, images, projects and ports. In the web interface, use the checkbox to include stopped containers.
Container terminals depend on exec permission settings.
Volume removal and clearing all unused images may be separately prohibited.

## Docker in GrigDesk Qt

On Linux and Android, the panel controls Docker on the computer selected in GrigDesk.
Check its name in the header before taking action. When you start the Linux client
with `--demo`, changes affect only the in-memory example.

In [Settings](settings.md), open Tools → Docker. The top switch enables the plugin.
Under Permissions, you can separately allow volume removal, cleanup of all unused images,
and access to the container terminal. Under Logs and statistics, set the number of lines
to show when opening a log and the refresh interval in seconds. Select Apply.

1. In Containers, search by name, service, image or port. Use the state filter next to the search field.
   Click a project to collapse it. The project’s “…” menu applies to the whole Compose group.
   Review the full list before confirming. Restarting a project can start stopped containers too.
2. Select a container row. A wide panel shows details on the right. In a narrow panel,
   use Back to return to the filtered list. Details include ports, networks and mounts.
   With a local connection on Linux, click a published TCP port to open its HTTP
   address if it is available on 127.0.0.1. For a paired computer, demo mode and
   other ports, the button copies the port number.
3. In Logs, select a timestamped line to mark the nearest sample on the CPU and memory charts.
   The client keeps the last two minutes of observations. If the line is too old or no sample
   matches, the panel says so. Pause the display to search or copy a fixed set of log entries.
   New lines continue to arrive in the buffer.
4. Select Terminal to start a shell in a running container. Ctrl+Shift+V previews a command
   before pasting. Press Enter separately to run it. Leaving the tab ends the connection.
   Reopening it starts a new shell.
5. To remove an image, volume or network, open its details. In Cleanup, select the categories
   to remove and review the confirmation. Cleanup affects the entire daemon.
   The report shows each result, including failures.

When the connection returns, the panel refreshes the list. Check the container
state before retrying an action. Reopen the terminal if needed.

## Result

The panel shows actual Docker state. Space measurements come from the daemon and differ by resource type.
In the web interface, loading placeholders preserve row spacing, including narrow layouts.

## Limits and recovery

Removing volumes can delete data. Shared containers may belong to another task.
An unavailable daemon does not mean an empty list.
Docker controls do not replace profile-specific environment creation/removal.

## Related articles

[Sandboxes](sandboxes.md) · [Plugins](plugins.md) · [Diagnostics](troubleshooting.md)
