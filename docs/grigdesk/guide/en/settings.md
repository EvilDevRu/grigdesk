# GrigDesk settings

Settings opens above the current screen and keeps drafts until application.

## Before you begin

Check the selected machine: server configuration and device preferences have different scopes.

## Settings in GrigDesk Qt

Select the gear or press Ctrl+comma. Use Ctrl+F to find a section, tab or individual
setting. On a phone, use the magnifying glass to search and the top arrow to open the
section list. When tabs do not fit, Agents shows a row of icons. Other sections
use a drop-down list of tabs.
Search uses labels and descriptions. Enter an agent name and wait for the catalog to load.
Select the agent in the results to jump to its row in the overview.
You can search for agent options and built-in plugin settings in the interface language.
This includes where a plugin appears, such as the forecast in the provider popover.
For a third-party plugin or a new server option, use the label shown in the form.
Results exclude field values, access profiles and pairing strings.

In Appearance and Chats, select **Preview** above the settings to hide or show the sample
conversation. It stays open or closed as you switch tabs within the section. In a short
window, the preview starts collapsed.

**Device.** Under Appearance, preview a theme, accent, density and scale throughout the
window. For more space between settings, set **Density** to **Spacious**.
Choose **Compact** to fit more rows on screen. On a phone, descriptions use the
full width below each switch.

The swift and its glow in the title bar use the new accent immediately.
When no chat is selected, the logo above **New chat** changes too. Cancel restores the
previous color. The next time you open the Qt client on Android, the swift, waves,
indicator and primary connection button use your saved accent. Turning off animations keeps
the waves and indicator still. The lavender swift and the blue and purple background
of the GrigDesk app icon keep their colors when you change the app theme or accent.
The language changes when you apply your preferences. Under Chats → New chat, pick a model,
access mode, effort and speed for new conversations on this device. Existing chats keep their settings.
Modes that require explicit selection are never inherited. Under Editor, set
wrapping and indentation. Enable saving on focus loss and trimming trailing whitespace
independently. Use Shortcuts to change the key combination for opening settings.

On Linux, Windows, and macOS, the window controls are part of the GrigDesk top bar by default.
Under Appearance → Behavior, turn on **Use system window frame** to switch to the system frame.
The main window and any open detached tool show the selected frame immediately.
Cancel restores the previous frame. Apply saves the choice on this device for all windows,
including the startup window.

Under Notifications, select events and send a test notification. When the window is
inactive, the running client can report a completed turn, a question or permission request
in a chat, or a database access request. Use **A chat needs your input** for questions
and permissions. System notifications omit message text and commands. [Cards under the bell](chats.md)
remain available with system notifications turned off. Quiet hours use device time.
Matching start and end hours mute notifications all day.

**Server.** Check the computer name in the header. Changes affect its connected devices.
Demo mode does not connect accounts or install software.

- Under Connections → Direct access on the server computer, pick a network and port, then apply
  the changes. Under Devices, select Pair a device, name it, check the address and select
  Create pairing string. Copy the single-use string to the other device. You can also
  revoke another device’s access here.
  To [show a phone QR code or create a computer pairing string](connections.md),
  click the machine name in the Qt top bar. This also works for a remote machine.
- Under Agents → Overview, compare availability and versions for all agents.
  Select a name to use that agent on other tabs. Select the key for Access, the model count
  for Models or the version for Installation. Use the named buttons above the form
  to switch agents on individual tabs. The buttons wrap to the next line when space is
  limited. Switching tabs keeps the same agent selected.
- Under Access, select Add profile and follow the sign-in steps.
  The first verified profile is selected automatically when the agent is idle.
  Select Activate to switch to another profile.
  On the MCP tab, wait for the selected agent's server list. A message tells you if
  the agent does not provide a list.
- Under Automation, configure pipeline start, context compaction and the arbiter.
  On the Arbiter tab, choose a model, effort and speed for reviewing stops and scheduled gates.
  Decide whether the arbiter may apply a fix after reviewing a stop.
  Enabling this option lets the arbiter revisit open stops it reviewed automatically
  if you have not started a discussion.
  Enable [decisions at scheduled gates](gates.md) separately. Automatic decisions and
  publishing are off by default. Enable the first three switches to delegate rework and
  keep final approval before publishing. **Allow automatic publishing** applies to all
  projects on the server. To enable it, first allow scheduled gate decisions or automatic
  continuation after a stop.
- Under Automation → Chat titles, keep Chat model or select a dedicated model and its options.
  Turn off Generate chat titles with AI to keep the start of the first message as the title
  and skip the additional request.
- Under Speech and meetings, choose a dictation language and recognition models.
- Under Integrations, connect GitHub and Telegram. For GitHub, enter the owner and
  repository. Each name starts with an ASCII letter or digit and can contain ASCII
  letters, digits, hyphens, periods and underscores.
- Under Integrations → Trackers, you can enable an available board with no setup form
  right away. If the driver needs credentials, select Configure, test the connection,
  save the credentials and enable the board in the same window. The first enabled board
  becomes the default. If you enable several, choose the default. Select Apply to save your changes.
  Disabling the last board clears the selection.
- Under Plugins, pick a module to change its settings. To install a package, choose a
  catalog entry or Install from Git. Check the source and version, then select Prepare.
  Review the commit, the version being replaced and any warnings. Install only from
  a trusted source or cancel the installation. Return to Plugins when installation
  finishes to update the list and menu. You can also refresh them from Plugins.
- System provides autostart, VPN, response compression, a server version check,
  session status and logging level. Checking the version does not install an update.

**Choose a model and speed.** Select the model field and type a model or agent name.
As in [chat](chats.md), selecting a star updates your shared favorites immediately.
When several agents are available, Quick picks shows favorites and recent models.
For chat titles and analysis of external content, the picker lists only compatible agents.

Speed appears alongside effort when the model supports acceleration. Plugins offer this
option for meeting and inbox analysis, commit messages and presentations. Faster modes
may use more quota or credits. Standard turns acceleration off. If a saved mode becomes
unavailable, select Default to reset it. Switching models resets model options.
Picking the same model again keeps them.

**Review and cancel.** Dots in the menu mark edited sections. Select the count at the
bottom to compare old and new values. Select a row to return to the setting or use its
undo arrow to revert the change. Undoing a model change restores its previous effort
and speed, as well as the access mode for new chats. For secret fields, review shows
that the value changed. Select Apply to save.
If someone changed a value on the server, compare the values and select Keep my change or undo the row. When a
request fails, accepted changes remain on the server. Retrying sends only pending changes.

Cancel discards the draft. Closing Settings with unsaved changes prompts you to discard them.
On desktop, the system close button dismisses a nested dialog first. If you have a draft,
confirm discarding it to close the application. If a message says the client is busy, wait for the operation.
Separately confirmed actions on profiles, devices, connections and packages take effect
immediately. Discarding the draft leaves these actions in effect.

### Update an agent in GrigDesk Qt

A yellow dot on an agent icon in the top bar indicates a new version. A dot on “+N”
belongs to a hidden agent. Select the group of icons to open the
[limits panel](usage-forecast.md#limits-in-grigdesk-qt). If the server permits an update,
a small download arrow appears next to the agent's name. Select it to prepare
the update for that agent.
The circular arrow on the right checks only the quota.

In Agents → Overview, select **Check for updates** to check versions.
For programs installed via npm, the list shows the installed package version.
If a program reports a different version, GrigDesk shows its full response.
The circular arrow beside it refreshes agent data and models. Select **Install**
beside a missing agent to review a plan for the selected server. You can install Claude,
GPT (Codex), MiniMax Code and Kimi Code here on Linux, Windows and macOS.
**Update** appears when a newer version is available and the server allows the update.
After you install, update or remove an agent, GrigDesk checks versions and models again.
If the list is still loading, a message and a progress bar show that the check is running.
This can take a few minutes. The list appears automatically. You don't need to install the agent again.

**Check failed** means GrigDesk found the package but could not verify that
the program starts. Select the circular arrow on the Overview tab. If the check
fails again, open Installation to review the version and available actions.

If the server runs on an Android ARM64 device, select **Install** next to GPT (Codex),
DeepSeek or GLM and confirm the plan. GrigDesk downloads Codex or the DSH package
shared by DeepSeek and GLM. If Android asks, allow installs from GrigDesk, go back
and confirm the action in the system dialog. Keep GrigDesk open on the server device
until the launch check finishes. Sign in or enter your key under Access.

Use the agent card to update or uninstall the program. If the download fails, check
your connection and whether a package is available for your server build. When you
connect to a server running on a computer, the programs are installed on that computer.

For Tripo, **Install** opens a form for the key and region. After saving, use
**Access** to edit the connection. Leave the key field blank to keep the current
key when changing regions. To disconnect, select **Remove key** and confirm.
**Install** reappears after the saved key is removed.

Select the version to open the Installation tab. **Update** appears only when the server
finds a newer version and allows the update. **Reinstall** and **Uninstall** may still
be available for the current version. To check manually, return to Overview and
select **Check for updates**.

DeepSeek, GLM and Qwen share one copy of [Harness](deepseek.md) and update together.
Overview counts the release once. Each eligible row shows a yellow dot and an arrow
from the installed version to the new one. Select **Update** once, either in one
of these rows or on the Installation tab.

If you use an external file, review the affected agents and the warning about
switching to a managed copy before confirming. GrigDesk preserves the external file.
When no update is available, you can still switch by selecting **Install** on the
Installation tab. The top of this tab shows the installed and available versions.
**Last operation** shows the previous result, which may come from another agent's card.

For npm installs, the server checks the package and its installation scripts separately.
If you see a release that has no verification profile yet, you need a version of the
GrigDesk server that supports that release.

Before an install, update or reinstall, the window waits up to 12 minutes for a plan.
The server may download the package and check its dependencies during this time.
Select **Cancel** to stop preparation. If preparation times out before you confirm,
the operation has not started. Open it again to retry.

Review the version, server command and warnings. Installation starts only after you
confirm. If the connection drops after you confirm, check the Installation tab
before trying again. Once it starts, select **Minimize** to keep
working. Reopen progress from the top bar or check the result on the Installation tab.
The dot disappears when the server confirms the installed version is current.
This works even when quota auto-refresh is off.

If an operation fails, check the reason and select **Retry**. Review and confirm the new plan.
If you see a model list warning after a successful installation, select ↻ on the
Overview tab. A PATH warning concerns running the agent from a terminal.

## Result

Confirmed settings are saved. Closing with unapplied changes offers an explicit choice.
Models can refresh after access has saved; Access saved followed by Recheck does not mean saving the key failed.
Recheck in the executor card without re-entering it.
Old 3D-settings URLs open the `studio3d` card in Plugins → Installed.
Provider settings/keys remain on their executor page.
External-panel shortcuts live in Interface → Keyboard shortcuts; enabling a package or choosing a library does not reset them.
Success notifications with a title or close control use a plain green check mark.
Confirmation/installation header icons have no coloured tile. Red identifies dangerous actions;
read the text and button before confirming.

## Configure quota refresh

Open **Agents → Limits**. If the list is empty, connect an agent on the **Access** tab.
The **Refresh quotas automatically** switch applies to all agents.
It defaults off, including upgraded installations without a saved choice, and applies to all devices using the server.
Apply saves it; before application the old choice remains and cancellation restores the original.
Other windows receive it while keeping unsaved input and warning about conflicts.
When off, last values and timestamps remain. Opening a popover, reloading or using an agent does not measure quota.
Press ↻ on the desired executor to update only its data.
Before the first check a message asks you to press ↻. Retry failures; provider rate-limit cooldowns remain.
Manual refresh also works with automation enabled.
Enabling and applying immediately checks stale quotas, then continues in the background.
Forecast samples require new measurements. After a server restart in manual mode, no snapshot exists until checking.
The setting changes neither limits nor chat execution.
If ↻ stops working after a server update and asks you to select an executor/update the window,
install the current client build: older interfaces omit the target executor.
Restarting the server alone does not update embedded clients. Then verify machine and automatic-refresh choice and Apply.

## Configure the VPN gate

Under System → Startup, enable **Wait for VPN before starting**. Set the VPN interface
and probe address if needed. Click **Apply**. The page shows the current values.
If they differ from the saved settings, restart the server to use the new values.

This option is off by default. When enabled, startup waits until the route to the probe
goes through the tunnel. Connections to a public relay have their own route check.

## Configure response compression

System → Network holds the “Compress server responses” switch. It is enabled by default.
The server picks a format for large JSON and text responses based on what the client supports.
Resumable downloads, event streams, the terminal and device pairing QR codes keep their usual format.
Turn the switch off when inspecting traffic through a proxy or debugging a response byte by byte.

Click Apply. The change takes effect immediately and applies to the save response itself.

## View computer resources

In the Qt client, click the CPU and RAM bars next to the connection button.
In a narrow window, click the pulse icon instead. The panel shows the last minute of activity
on the connected computer. RAM covers physical memory only. Swap appears separately.
A bar turns orange after three consecutive readings at or above 90%.
If the connection drops, the header shows dashes and the panel keeps the last readings
with their time.

Below the graphs the panel lists the disks of that computer: mountpoint on the left,
free space on the right and a thin usage bar across the full width. The partition holding
the GrigDesk data folder is marked “· GrigDesk” and comes first, followed by the root
partition and the rest by ascending free space. Three partitions are shown first;
the others open with the “N more disks” button and collapse back. An icon on the button
means a hidden partition is nearly full. Free space turns red below 10 GB and yellow
below 30 GB. Hover a row to see the full path, used and total space and the percentage
used. In a short window the content scrolls while the title stays in place.

## Storage

Open **Settings → Server → Storage** and check the machine name. This section requires
a GrigDesk server on Linux with storage settings support. A connected phone shows the
same server's storage. If you see a Linux requirement, check the selected server in the top bar.

- **Overview** shows free space on the artifact volume, the last automatic check and
  the last manual cleanup. Refresh reads existing figures. Select **Measure usage**
  to count results, temporary files, cache and other data. For
  [manual cleanup](data-and-backups.md#clean-up-in-settings), choose a category and set
  the minimum age in days. This leaves automatic retention periods unchanged.
- **Auto cleanup** applies to all projects and to chats outside projects. Set expiry
  times for temporary files and results. Interrupted runs have a separate switch
  with confirmation and a separate retention period. Check the
  [cleanup rules](data-and-backups.md#automatic-cleanup) before shortening a period.
  Existing files can expire at the next check.
- **Limits** lets you set a size warning, a free space reserve and a limit per run.
  Under **Project quotas**, select a project and set the total for its runs and the
  limit for one run. Each limit is in GiB. Set a limit to 0 to disable it.
  The lower of the server and project run limits applies. A project's limit per run
  cannot exceed its total quota.

Edit several projects and select **Apply** once. If settings changed on another device,
review the current values before saving again. No restart is required after saving.

By default, the chat shows a warning at 10 GiB. Hard limits are off by default. They
apply to new runs even when automatic cleanup is off. GrigDesk may refuse to start a
run or stop it if space is insufficient. Files already written stay on disk.

## Limits and recovery

Supported executors show [saved access profiles](access-profiles.md).
Profiles are saved immediately without Apply. After removal, “To install” shows the version
available for download. The removed executor’s models disappear from the list.
Profile migration starts a new per-profile forecast journal. The old `balance-log.json` remains on disk;
its samples are not mixed into the new forecast. This is a clean statistics start rather than deletion.
The server saves keys; manual machine-environment changes may require restart.
Available models and key probes do not prove paid requests work.
Settings-load failures require restoring connection or reloading.

## Related articles

[Executors](chats.md) · [Connections](connections.md) · [Speech](speech.md) · [Plugins](plugins.md) · [Qwen](qwen.md)
