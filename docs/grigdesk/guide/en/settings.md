# GrigDesk settings

Settings opens above the current screen and keeps drafts until application.

## Before you begin

Check the selected machine: server configuration and device preferences have different scopes.

## Settings in GrigDesk Qt

Select the gear or press Ctrl+comma. Use Ctrl+F to find a section, tab or individual
setting. On a phone, use the magnifying glass to search and the top arrow to open the
section list. When tabs do not fit, Agents shows a row of icons. Other sections
use a drop-down list of tabs.
Search uses labels and descriptions. Results exclude field values, access profiles and pairing strings.

In Appearance and Chats, select **Preview** above the settings to hide or show the sample
conversation. It stays open or closed as you switch tabs within the section. In a short
window, the preview starts collapsed.

**Device.** Under Appearance, preview a theme, accent, density and scale throughout the
window. The swift and its glow in the title bar use the new accent immediately.
When no chat is selected, the logo above **New chat** changes too. Cancel restores the
previous color. The next time you open the Qt client on Android, the swift, waves,
indicator and primary connection button use your saved accent. Turning off animations keeps
the waves and indicator still. The lavender swift and the blue and purple background
of the GrigDesk app icon keep their colors when you change the app theme or accent.
The language changes when you apply your preferences. Under Chats, pick a model
and its options for new conversations. Existing conversations keep their own settings.
Modes that require explicit selection are never inherited. Under Editor, set
wrapping and indentation. Enable saving on focus loss and trimming trailing whitespace
independently. Use Shortcuts to change the key combination for opening settings.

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
  Select Activate to use the new profile.
  On the MCP tab, wait for the selected agent's server list. A message tells you if
  the agent does not provide a list.
- Under Automation, configure pipeline start, context compaction and the arbiter.
  Under Speech and meetings, choose a dictation language and recognition models.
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

**Review and cancel.** Dots in the menu mark edited sections. Select the count at the
bottom to compare old and new values. Select a row to return to the setting or use its
undo arrow to revert the change. Undoing the arbiter model also restores its previous
effort. For secret fields, review shows that the value changed. Select Apply to save.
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
a small download arrow appears next to the agent's name. Select it to go straight to
the confirmation for that agent.
The circular arrow on the right checks only the quota.

In Agents → Overview, select **Check for updates** to check versions.
The circular arrow beside it refreshes agent data and models. **Install** appears only
when the program is missing and the server allows installation. If the agent needs
you to sign in, the program is already installed. **Update** appears when a new
version is available and the server allows the update.

Select the version to open the Installation tab. Agents that support manual updates
offer **Update** here even without a dot. If you use an external copy of
[Harness](deepseek.md), **Install** on this tab switches DeepSeek, GLM and Qwen
to the shared npm package.

Review the version, server command and warnings. Installation starts only after you
confirm. You can cancel before it starts. Once it starts, select **Minimize** to keep
working. Reopen progress from the top bar or check the result on the Installation tab.
The dot disappears when the server confirms the installed version is current.
This works even when quota auto-refresh is off.

If the plan expires, reopen the operation and review the new command.
If you see a model list warning after a successful installation, select ↻ on the
Overview tab. A PATH warning concerns running the agent from a terminal.

## Settings in the web interface

1. Open settings with the gear icon in the top bar or through the application menu.
2. Find a page using search or the section tree. Choose an executor's own card for its settings.
3. Change values and read warnings. Drafts survive page navigation.
4. Apply and wait for the response. Resolve any stated failure and retry.
5. F1 opens help for the selected page above the unfinished form. Close help to return.

When you first open Executors, wait for the list and the card to load.
The quota auto-refresh setting loads separately at the top of the page.
If the server returns an error, select Retry loading.

A yellow dot on an executor icon in the top bar means an update is available.
A ring spins during installation. If the dot is still visible, it stays inside the ring.
The number on the bell shows how many notifications you missed in this window.
Open the notification history to mark them as seen.

Interface language is a device preference and changes immediately. English and Russian apply to help contents,
search and articles as well as buttons. An open help window keeps its selected article when language changes.
Cancel does not undo a language change. The website link carries the selected language.
If an older server lacks English help, the reader shows the Russian guide with an explanation.
The standalone help website has its own language selector and remembers its choice.

Select the language in Interface → Behavior → Interface language. Labels in chats, tasks,
pipelines, routes, meetings and tools update without reloading the page. Dates, numbers,
help text and accessible names follow the selected language. Your task titles, messages,
drafts and file contents keep their original text.

Dismiss a toast with its cross or swipe left/right over its title, text or empty area.
A short swipe returns it to place. Buttons/details retain their ordinary behaviour;
swiping neither approves a request nor opens its target. The notification remains viewed in bell history.
Touch and focus pause its timer. On phones, searchable menu input keeps ordinary field text size;
type part of a name and select a result.

Automatic pipeline start on creation is configured under Automation → Launch. The enabled
toggle (default) starts the pipeline right after confirmation in the task card. The disabled
one creates the pipeline without running nodes: the card shows "awaiting start", executors
can be assigned per node before work begins, and the start is performed by the "start run"
button on the pipeline card. The setting applies to all devices and affects only the manual
launch from the task card — rule-based auto-launches and bulk start work as before.
Scenario: [pipeline launch and operation](pipelines.md).

System notifications are enabled and tested under Interface → Notifications: the button requests
the device permission and immediately shows a test notification. In the Android app the system
itself displays them through the GrigDesk alerts channel; the permission can be revoked in the
app's system settings. Tapping a notification opens its target after unlocking.

On Android, turn on Interface → Behavior → Background operation to keep the connection
and event handling active when GrigDesk is minimized or the screen is off. This mode uses
more battery and works without notification permission. In the experimental APK, an Android
service runs local work. A remote machine keeps running its own work. Force-stopping GrigDesk
in Android ends local work.

## Configure chat titles

In Qt, open **Settings → Automation → Chat titles**.
On the web, open **Settings → Chats and pipeline → Chat titles**.

**Generate chat titles with AI** is on by default. Each new chat without a linked task
or a custom name uses one additional request against your provider's quota. The model
receives the beginning of your first message without attachments or project
context. If you select a different provider, that provider receives the text.

1. Turn the switch off to keep the opening words of your message as the title.
   Your model and its settings are saved.
2. Leave **Chat model** selected to use the model of each conversation. GrigDesk uses
   low effort when available and the model's default otherwise.
3. Pick a specific model to adjust effort and speed independently. Only supported
   settings appear. Switching models resets them. Faster modes may use more quota.
4. Click **Apply**. The setting is shared across devices connected to this server.
   Existing titles stay unchanged.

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

Executors has one Automatic quota refresh switch above card selection.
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

In System → Startup → VPN gate, enable tunnel checking before server startup and optionally set interface/probe address.
The default is off. When enabled, startup waits until the route to the probe goes through the tunnel.
This check applies only at startup. GrigDesk uses the system route to reach a relay.
Apply saves; OK saves and closes; Cancel discards unapplied changes.
Changes take effect after server restart. The page shows active values and warns when saved configuration differs.
Restart is above in the same section.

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

In the main app, click CPU/RAM in the header or in the second bar on phones.
The resource window shows compute, memory and disks with readings, temperatures when available and usage bars.
Large load/memory figures are above disk rows. Yellow/red edges and free space identify nearly full partitions.
The list scrolls below a fixed header; closing returns to the previous screen.
Connection loss keeps the last snapshot with its age.

## Limits and recovery

Supported executors show [saved access profiles](access-profiles.md).
Saving and activation are separate immediate actions without general Apply.
Profile migration starts a new per-profile forecast journal. The old `balance-log.json` remains on disk;
its samples are not mixed into the new forecast. This is a clean statistics start rather than deletion.
The server saves keys; manual machine-environment changes may require restart.
Available models and key probes do not prove paid requests work.
Settings-load failures require restoring connection or reloading.

## Related articles

[Executors](chats.md) · [Connections](connections.md) · [Speech](speech.md) · [Plugins](plugins.md) · [Qwen](qwen.md)
