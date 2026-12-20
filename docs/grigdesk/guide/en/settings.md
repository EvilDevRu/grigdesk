# GrigDesk settings

Settings opens above the current screen and keeps drafts until application.

## Before you begin

Check the selected machine: server configuration and device preferences have different scopes.

## What to do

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
