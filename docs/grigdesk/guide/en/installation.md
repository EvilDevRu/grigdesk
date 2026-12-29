# Installing the application

Choose your operating system and processor on the [GrigDesk website](https://grigdesk.com)
or the GitHub release page. Available downloads vary by release.

[Linux](installation.md#linux) · [Windows](installation.md#windows) ·
[macOS](installation.md#macos) · [Android](installation.md#android) ·
[Qt client](installation.md#grigdesk-qt-client)

## Linux

The full release targets x64 and ARM64 with separate offline ZIPs. On x64 you can also
use `grigdesk-install` or the Debian package. For ARM64, check the release notes for
the matching archive and installation instructions.

### Linux x64 installer

Linux x64 releases with the installer script use Qt for the desktop app.
Choose `local` for the Qt client and the server, or `remote` for the client alone.
The client needs glibc 2.34 or later, a graphical environment and FUSE 2.
In `server` mode, glibc 2.28 is sufficient. The server runs without a window or Qt libraries.
The offline ZIP and Debian package for the same release include the same client.
The online script requires internet access, curl, gzip, and coreutils. It reports missing
dependencies without installing them. GrigDesk itself needs no source checkout, Node.js, or npm.

Before migrating from a portable installation, close its window and server and keep the data folder.
If you have a registered installation, check the migration instructions below first.

Download `grigdesk-install` and open a terminal in the download folder. To install the desktop
app and local server, run the following commands. For the client alone, replace `local` with `remote`.
For a headless server, use `server`.

```sh
chmod +x grigdesk-install
./grigdesk-install install local
```

- **Standalone installer (0.2.0).** The executable includes the earlier Electron app and the server.
  Run it directly as shown above. Invoking it with `sh` will fail.
- **Online script.** Choose separate program and data folders. Review the version, paths,
  and download size. The script downloads the selected components only after you confirm.
  To choose a mode interactively, run `sh ./grigdesk-install` instead.

In `local` or `remote` mode, open GrigDesk from the applications menu and
[set up your first agent](getting-started.md). In `server` mode, start the service manually.
The installer registers the service without enabling or starting it.

### Offline ZIP and .deb for Linux x64

For releases with offline assets, choose your package from the release downloads. Install the
Linux x64 dependencies before going offline. Both packages work without source
code or system Node/npm.

- **ZIP.** Extract `grigdesk-X.Y.Z-linux-x64-offline.zip`, open a terminal in the extracted
  directory and run `sh ./grigdesk-install --source-dir "$PWD"`. Installation uses your
  profile without sudo.
- **Debian / Ubuntu.** Run `sudo apt install ./grigdesk_X.Y.Z_amd64.deb`. Open GrigDesk from
  the application menu as your regular user. The first launch installs into your profile using
  the files in the package. Later launches open the installed app.

Removing the .deb keeps the application and user data. To prepare an update while offline,
run the installer from a second, newer ZIP with the same profile. The regular website update
channel is available once you reconnect, without apt or sudo. The dev .deb needs an internet
connection on first launch.

### Migration and automation with the online installer

The v3 package format includes `control.tar.gz` with the `grigdesk-ctl` command.
Close the registered installation’s window and server before its first switch to Go.
Use `--migrate-to-go` for separate terminal confirmation. For automation, use
`--yes --migrate-to-go --expected-current-sha <sha256>` for the existing `current.json`.

For a new unattended installation, specify the mode and confirm with `--yes`.

```sh
sh ./grigdesk-install --yes --mode server --root /chosen/program --data-home /chosen/data
```

`install local|remote|server` remains supported, as do the absolute path flags `--root`, `--data-home`,
`--user-data`, `--bin-dir`, `--applications-dir` and `--unit-dir`. Spaces are supported.
`--launch` opens the window after local/remote installation and requires GUI/FUSE beforehand.
Without it, installation over SSH is allowed, with a warning about later window launch requirements.
If FUSE is unavailable, run `APPIMAGE_EXTRACT_AND_RUN=1 grigdesk` in a graphical session
after installation. The AppImage will extract into a temporary directory.

The script pins exact hashes and sizes for the index and helper. The helper verifies the signed release
before installing components. Failed integrity checks prevent execution.
The old `--verify` command does not apply to the shell script: installation includes verification.

## Windows

Check **Settings → System → About → System type** to choose the x64 or ARM64 offline ZIP.
Extract the entire archive, open PowerShell in that folder and run the installer.

```powershell
.\grigdesk-install.ps1
```

Confirm the installation. The script uses the files next to it and installs GrigDesk in
`%LOCALAPPDATA%\GrigDesk` by default. Use `-Yes` for automation. For Linux tools, use WSL 2.

Open GrigDesk from the Start menu. On first launch, the window selects the local
profile and starts the bundled server. Remove the program via Installed apps.
Server data is stored separately under `%USERPROFILE%\.grigdesk`.

### Windows factory preview from source

To test the factory from source on Windows x64 or ARM64, install Go 1.27.4
and run `npm --prefix server run build:factory` at the repository root.
The command builds `bin/factory.exe`. Starting the source server with
`npm start` also builds the factory.
Profile hooks use Bash from Git for Windows. For a custom installation,
set `FACTORY_WINDOWS_BASH` to the absolute path to `bash.exe`.

Native checks without WSL2 passed on x64 and ARM64 for a pre-published
command route. On both architectures, the server started from source and the
editor published a draft and replayed its receipt. Browser transport for Windows
pipeline stages is being developed separately.

## macOS

On a Mac with Apple silicon and macOS 15 or later, choose the `macos-arm64` offline ZIP.
Extract the archive, open Terminal in the extracted folder and run the installer.

```sh
sh ./grigdesk-install --source-dir "$PWD"
```

Choose `local` for the desktop app and server, `remote` for the client alone or `server`
for a headless server. Installation uses the downloaded files and macOS
system tools. Use a dedicated data folder with an absolute path that contains no spaces.
Keep the program and data folders outside each other. The home folder itself is reserved.
If installation is interrupted, repeat the command with the same files, mode and paths.
For server modes, run `grigdesk-ctl server start --wait` to start the service,
`grigdesk-ctl server stop` to stop it, or `grigdesk-ctl server logs` to view its log.
For automation, `grigdesk-ctl server start --json` waits for readiness and returns the server status as JSON.
For window modes, run `grigdesk-ctl open` to open the application.
On macOS, the local window and `grigdesk-ctl device` commands use the key stored
in this installation's data folder.

For a development build, **Run workflow** in GitHub Actions selects Linux x64 and macOS
by default. Clear Linux to get just the Mac candidate as an Actions artifact.

## Android

For a phone or tablet with Android 11 or later and an ARM64 processor, choose the
`android-arm64` APK. Use `android-x86_64` for an x86_64 emulator. Install and update
the APK separately from the desktop app. Open GrigDesk and [pair your computer](connections.md)
using its QR code or pairing string. The selected computer runs the agents.

### Local server in the Android probe build

Open the Android probe APK from its app icon. On first launch, the window starts
the local server, selects This device, and connects automatically when the server
is ready. On a cold start, wait for the “Starting server…” window to close.
The same window appears on return to the app if the local connection needs to be restored.
If startup fails or takes longer than two minutes, the main window opens with the
current connection status. The probe APK supports resuming a saved command route on Android ARM64.

## After installation

On your computer, open GrigDesk and [set up your first agent](getting-started.md).
In `remote` mode, the installer skips the local server.
[Connect to the machine](connections.md) that holds your projects.

## Command menu

Run `grigdesk-ctl` without arguments in a terminal. The header shows the version, server
and window status. Use the arrow keys to highlight an item, Enter to select it, and Esc
to go back. Builds started from the menu display progress and their results on the same screen.
Press Ctrl+C to cancel the build, then Enter or Esc at the result to return to the selected target.
Confirmation screens start on Cancel. Set `NO_COLOR=1` for text without color.
With `TERM=dumb`, progress stages appear on separate lines.

The **Application** section of the **Build** menu lists the GrigDesk targets.
Android APK and the Linux Qt client are listed below under **Separate builds**.

In a Linux checkout, select **Build → Qt client** or run `grigdesk-ctl build qt`.
You need CMake, Ninja, a C++17 compiler, Go with cgo, OpenGL headers, and Qt 6.9 or
later with Quick, Concurrent and DBus. If Qt is outside the system paths, set
`CMAKE_PREFIX_PATH` to the Qt SDK prefix. To use a local toolchain without setting
`PATH`, put the CMake executable or wrapper at `bin/qt-toolchain/bin/cmake` inside the checkout.

After building, select **Open window** or run `grigdesk-ctl open-qt`. The Qt client
checks the port configured in `ctl`. If the local server registered for that port
is stopped, the client starts it. To launch Electron, select **Open window (legacy)**
or run `grigdesk-ctl open`.

## Checking a candidate from source

On Linux x64, open **Distribution** in the `grigdesk-ctl` menu and select a target.

- **Linux x64** runs the full release recipe in a source snapshot and prints a UUID.
- **Windows x64** builds a local offline ZIP and prints its path. The build machine needs
  Wine with support for 32-bit NSIS programs. Run the installer from the ZIP on Windows.
- **Android APK** runs the same debug build as `grigdesk-ctl build apk`.

Builds are saved under `~/.grigdesk/dists/` by default. The Linux bundle is in
`dist-build-*/release-artifacts/`, the Windows ZIP is in `dist-windows-*/`, and the
Android build writes `grigdesk-mobile-debug.apk` directly in `dists/`.

The local Linux x64 distribution menu cannot build **macOS Apple silicon**, **Linux ARM64**
or **Windows ARM64**. Release downloads are built separately.
The terminal command and the **Linux x64** menu item show the share of completed stages, the current stage and its
latest output line. The log directory appears after the snapshot is prepared, and the bar
reaches 100% once the verified candidate is recorded. On Linux the native server tests
use a dedicated scope in the user systemd manager. Building the AppImage requires curl, unzip, and 7z.

For Linux and macOS, `dist check` installs all three modes in temporary profiles.
`--from` accepts an Actions artifact directory and uses the official product key.
`--local-run` accepts a UUID printed by a native build and uses its private run record.

```sh
grigdesk-ctl dist check --from /artifact/directory
grigdesk-ctl dist check --local-run <UUID>
```

On Apple Silicon, **Build → All** and `grigdesk-ctl build all` run
`dist build --channel dev`. This requires macOS 15 or later, the Xcode tools,
native Node, and the Homebrew formulas in `tools/ci/Brewfile.macos`.
The build checks its environment. On a new machine or after a setup error, you can run
`bin/utilities/ctl dist doctor` from the repository root and review `ok` and `checks`
in the JSON report. After verification, use the run UUID
with `dist install --local-run <UUID>` and specify the installation mode and paths.
Official candidates have their own signing key.

Verification uses isolated working folders. On macOS, Ctrl+C waits for the server started by that check.
This includes a service that is still starting.
If ownership or shutdown cannot be confirmed, the command prints the retained installation and log path.
Preparation caches are stored separately from verification results.

## Limits and recovery

Verified archives stay in a private cache. After an interrupted download, the incomplete file is downloaded
again in full. An unknown or incomplete installation folder is preserved: keep its files and failure reason.
Repeating a completed installation uses the regular updater and keeps the previous maintenance helper.
Do not remove data or registration to get around a collision.

The website keeps the two most recent lightweight releases per channel. If a long-saved script can no longer
find its pinned files, download a new script from the official website.
A clean VM, real window and official Actions candidate require separate owner acceptance.

## GrigDesk Qt client

After installing with the Linux script, open GrigDesk from the applications menu or run
`grigdesk`. For the standalone Qt build, run `bin/grigdesk-qt` from the extracted archive.
The installed client stores settings, drafts and saved computers in the `qt` subfolder of
the desktop profile. When moving from Electron, you may need to pair remote computers again.
The `--lang ru|en` option sets the language for the current launch only and leaves the saved profile language intact.
Install the APK alongside the main app on ARM64 devices with Android 11 or later.
If you see two GrigDesk icons, choose the lavender swift on a blue and purple background
with a bright arc. Your Android launcher determines the shape of the icon.

On the Android pairing screen, select **Try without connecting**. Open a sample chat
or choose **Sections** → **Board** or **Pipeline**. To return to pairing, go to the
chat list and tap the arrow in the top bar. Use sample data in demo mode.
Connect a computer to work with your own projects.

Update the app through the store you installed it from. In the GitHub edition, open
**Settings** → **About** → **Android releases on GitHub**. Choose a newer Qt Android
release, download the signed APK and confirm installation in Android. The preview
and public Qt editions install separately. Pair your computer again on first launch
of the public edition. The privacy policy is available on the pairing screen and
under **About**, where you can also read component licenses in the public edition.

Find the Qt technical build number (`0.3.x`) under Settings → About.
On Linux, run `bin/grigdesk-qt --version` to see the same number. The main app
and server have their own version numbers.

In `remote` mode, add your computer on the connection screen. In `local` mode, wait for
the startup window to close. On first launch the client connects to this computer
and starts its server if necessary. Later launches return to your chosen machine.

To quit GrigDesk Qt on Linux, close the main window. If you have disconnected
from the computer, close the connection window. The client stops checking the server
connection when it exits. You can leave the `grigdesk-ctl` menu open.

If the client started the local server as a child process, it stops that server on exit
even if you switched to another computer. Services, separately started servers and
remote computers keep running.

Review active chats, background agents, queued messages and pipelines in the exit dialog.
Choose **Cancel** or press Esc to keep working. **Stop and exit** stops pipelines, then the
server saves history and shuts down. Wait for the window to close. If verification fails,
retry the check. If you exit without confirmation, check the tasks after restarting.
Pipelines already stopped remain paused. [Resume a conversation](chats.md).

If you installed only the client, [pair a machine](connections.md) on first launch.
In Qt on a connected computer, select the machine name in the top bar, then Phone.
On your Android phone or tablet, tap Scan QR code, allow camera access and scan the code.
Check the address and select Connect. For direct pairing by string, choose Computer. Name the new device,
check the server address and create a pairing string.
See [how to grant or revoke access](settings.md). On Linux, pairing requires
a Secret Service keyring and libsecret.

Click + to choose a model and workspace. You can write, pin, archive and restore chats.
When you reopen the same chat on the same connection, Qt restores your
[draft text](chats.md) on this device. Attach any files again.

After you connect, the top bar shows installed or available chat providers. Installed
providers stay visible before sign-in and during a temporary model catalog outage.
Tripo appears once you configure its key, even though it has no chat models.
While the server checks models, you can open New chat and enter a title.
The model list fills in automatically when loading finishes. If it stays empty,
select Refresh in the model picker. To check access and models again after an outage,
select ↻ in **Settings → Agents → Overview**. The top bar and model picker update automatically.

Select the group of provider icons next to the connection in the top bar to see
[provider limits](usage-forecast.md#limits-in-grigdesk-qt). The “+N” count shows how many
icons did not fit. The panel includes those providers too. Demo mode uses sample values.
If a download arrow appears next to an agent's name in the panel, select it to
[update an agent](settings.md#update-an-agent-in-grigdesk-qt) without opening Settings.

Use the left menu to switch sections. In [Projects](projects.md#projects-in-grigdesk-qt),
select a row to open the project or its chat icon to see conversations for that project.
Pipeline lets you start a chat for a task.

Select the four squares on the left to open the tools menu. The current section is highlighted.
Click a row or use ↑ and ↓ to move through the list and press Enter to select a tool.
To close the menu without switching sections, press Esc, click the four squares again
or click outside the menu.

The **Terminal** button stays at the bottom of the right rail. Click it or press Ctrl+Shift+3
to open a shell below the workspace. Check the machine name next to the title. The shell
starts in the server user's home directory. Demo mode simulates commands. Drag the top
edge to change the height. On phones and in short windows, the terminal fills the workspace.

The close button hides the panel and keeps the session running. To end it, select the
square stop button and confirm, or type `exit`. After a disconnect, start a new session.
Switching machines closes the previous session.

Ctrl+Shift+F searches the output. Ctrl+Shift+C copies the selection. Select **Commands
from chat** to copy a snippet and the terminal icon to return to the shell. Press
Ctrl+Shift+V to review a single line before pasting. Press Enter separately to run it.

Other tools on the right open alongside your chat when there is enough room.
Select a tool again to close its panel. Drag the edge of the chat list or side panel
to change its width. The app remembers each panel’s size. Double-click an edge to restore its default. On Linux, select Open in a
separate window. Close the window to dock the same tool with its search intact.

In [Board](tasks.md#board-in-grigdesk-qt), switch between List and Kanban and select sources and a role.
Search by number, key, title, status, project or assignee.
In [Sandboxes](sandboxes.md#sandboxes-in-grigdesk-qt), start a sandbox, check its log
and open a worktree in the editor.
When you return, the app refreshes the data and restores your search and scroll position.
Each section keeps its own search until you switch connections or close the window.

With a chat open, use Ctrl+Shift+F or the focus button in the top bar to hide the menus
and list. Press the same shortcut or Esc to bring them back. On a phone use Sections,
Chats and Tools at the bottom. Both menus support search. Swipe right from a conversation
to see the list and left to return to the same draft. The bottom bar hides while the
on-screen keyboard is open.

Open [Editor](qt-editor.md) on the left or press Ctrl+Shift+1 to work with files,
Git and chat for a working tree. In the editor, Ctrl+Shift+F searches the project.
Search and copy items on the task shelf. Open [Docker](docker.md) with Ctrl+Shift+6.
Pick a container to see its logs and CPU and memory charts. The project menu controls
the whole Compose group. When connected, [Agent browser](browser.md)
lets you view and take over server tabs. For SSH, open the SSH panel. For a container shell,
open the Terminal tab of a running container. Plugins without a native Qt panel show an information card.

Open **SSH** on the right (Ctrl+Shift+4). Open sessions appear first, followed by
servers grouped by project. The current chat's project comes first. Select a server to sign in.
A green terminal icon means you can resume a session or choose from several numbered sessions.
Select + in the server row to start another session. In a narrow panel, select **SSH servers**
above the terminal to switch servers. The first session stays open.

Select + in the header to add a server. Enter the project,
name, role, host, username and port. Use the pencil to edit or remove a profile.
Removing a profile ends all its sessions.

When signing in, verify a new fingerprint with the administrator.
Only replace a saved key after checking why it changed. Enter the password and check
the role on the connection button. The app does not save the password.
Demo mode simulates commands without a password or access to a server.

Expand the panel to see the list alongside the terminal. Closing the panel keeps sessions
open. If the connection drops, choose Reconnect. Input is never replayed. If a session ends,
return to the list and start a new one. To sign out, choose End session and confirm.

Use **Agent commands** below the terminal to grant or revoke
[access to the selected session](plugins.md) for agents in all chats.
Access is off by default. Review each command above the message box in the agent's
chat or open the request details from the notification bell.

Choose Insert into SSH below a shell snippet in an agent reply. If the snippet has several
lines, select one by its number and text. Review the session and command, then choose Insert.
Press Enter in the terminal to run the command. Repeat for the next command.
Ctrl+Shift+V previews clipboard text, which must be a single line. Use the search icon or
Ctrl+Shift+F to search terminal output. Select text and press Ctrl+Shift+C to copy it
or choose Add to draft to quote it in a chat. Check the recipient and remove secrets
before sending. You can undo the insertion until the next edit to the draft text.

In [Databases](plugins.md) on the right, choose a driver, connect directly or over SSH,
open a table and run a query. Select the current database card above the workspace
to switch connections. To allow agent requests, choose a chat and a duration.
Demo lets you try both approval steps offline using sample data.

To choose the local port on Linux for one launch, run `bin/grigdesk-qt --local 8140`
with your own port. To explore the client offline, run `bin/grigdesk-qt --demo`.
Demo changes last until you close the window. It displays attachment names only
and does not run agents.

Before sending, check the selected computer, model, permissions, task and working directory.
Changes affect chats and tasks. Other participants can see your task comments.
Assessing tasks, running an agent and compacting context can use quota.

The chat list groups pinned chats first, followed by date groups. Click the conversation
title to rename it. Click its folder to pick the project, repository and task.
Search above the list looks at titles and messages. The magnifying glass in a chat searches
loaded messages. Open the ⋯ menu for chat actions. The paperclip attaches up to eight files
of 16 MiB each. A copied image pastes into the composer with the usual shortcut and joins
the same attachment list. Each image chip carries a small thumbnail so several pictures
stay distinguishable before opening. Select an image chip to open the preview panel above
the composer: arrows browse the draft images, Esc or the panel cross closes it. A small picture keeps its
original size, a large one fits the panel. The cross beside the name removes the attachment.
On Linux the microphone uses the system `parec` utility and transcription on the server. Click again to stop recording and review the draft before sending.

Open settings with the gear or the ⋯ menu in a chat. Under Appearance, choose a theme,
density, corner radius, font and font weight. You can speed up animations or turn them off.
Interface scale ranges from 80% to 150%. Narrow or short windows limit zoom to keep
controls accessible. Your selected scale stays saved and returns when the window has enough room.

Corners are slightly rounded by default. Under Corner radius, choose Square, Subtle,
Regular or Large. To match the Regular setting from version 0.3.4, choose Large.

Choose one of five accent colors or enter a custom color as `#RRGGBB`.
The app adjusts low-contrast colors for the current theme and keeps the original value.
Clear the field or select a swatch to return to the palette.

Open About → UI Kit to try the theme, corner radius, density and accent on actual controls.
On a phone, use the arrow in the header to open the section list. The sample
buttons, notification, loading and error states only affect this page. Appearance changes
preview throughout the window. Select Apply to save them on this device. The count at the
bottom opens [change review](settings.md). Cancel discards the draft. Closing with × or
Esc asks for confirmation if you have unsaved changes.

Use Chats to set the font size, conversation width,
model labels, previews and send shortcut. Under Side menus, select a side, use the arrows
to reorder buttons and the check marks to hide them. You can hide the Terminal button.
Its position is fixed.

On Linux, the window controls are part of the top bar. Drag an empty area of the bar
to move the window or double-click it to maximize or restore the window.
Drag an edge or corner to resize it. Closing a detached tool returns it to the main window.
To restore the system title bar for both windows, go to Settings → Appearance → Behavior,
turn on “Use system window frame” and select Apply.

Click the model below the input to change the model, permissions, speed and effort.
The context button
shows usage and the working threshold. If a session is available, compaction and memory
reset each require confirmation. Both keep your chat history.

The window tracks agent activity across multiple chats. Select the bell next to Settings
to see [questions and permission requests from agents](chats.md).
If delivery fails, refresh the history before resending.

If you need to transfer memory when [changing folders](chat-workdir.md), complete the
switch in the main app. Use [Qt settings](settings.md) to manage access profiles,
server preferences and plugins.

## Related articles

[Getting started](getting-started.md) · [Updates](updates.md) · [Data](data-and-backups.md)
