# Installing the application

GrigDesk uses Qt for its window. Install both the client and the server to work on
one computer. You only need the client to connect to another computer.

For a test build, open `grigdesk-release.yml` in GitHub Actions and select `dev` for
both the branch and the channel. Clear Linux x64 and select any combination of Windows x64,
macOS Apple Silicon, macOS Intel and Android. Leave publishing off. Download the archives
from **Artifacts** after a successful run. Test APKs from dev use a temporary key.
Use a clean emulator or a device without a regular GrigDesk installation.

GitHub Actions runs marked `rehearsal` are for testing installers. For everyday use,
download a published release. Linux and Android packages from a rehearsal use temporary
keys and cannot update a regular installation.

## Windows and macOS

Test builds for Windows x64 and macOS 15 or later are available as artifacts of a
successful `grigdesk-desktop.yml` run in GitHub Actions. Extract the downloaded
archive. Use a build from a trusted source. The operating system may block test
installers without a publisher signature. Do not add a Windows rehearsal certificate
to your trusted certificates.

- On Windows, run the file ending in `windows-x64-Setup.exe`. The installer creates
  Start menu shortcuts for your user account.
- On a Mac, choose `macos-arm64.dmg` for Apple Silicon or `macos-x64.dmg` for Intel.
  Open the image and run **Install GrigDesk**. The app is installed in
  `~/Applications/GrigDesk`. Keep the app and the `backend` directory together.

When testing the Windows build in Wine, the window uses software rendering by default.
If the splash screen freezes, check for a manual Qt rendering override.

Both installers offer three modes.

- **Local** is the default. Open **GrigDesk**. The client starts the bundled server
  if needed. Closing the window stops only the server it started.
- **Remote** installs the client only. [Pair it with a computer](connections.md).
- **Server** installs the server only. Run **GrigDesk Server** on Windows or
  **GrigDesk Server.command** on macOS. Leave the terminal open while using the server.

You do not need WSL, a Linux host or a separate installation of Node.js or npm.
The default server data directory is `~/.grigdesk` in your home folder.
To switch modes, reopen the installer and select **Change components**.

## Before you begin on Linux

- On Linux x64 the Qt window requires glibc 2.34 or later. A standalone server requires
  glibc 2.28. On ARM64 the minimum is 2.39. Run `uname -m` to check your architecture
  and `getconf GNU_LIBC_VERSION` to check your library version.
- Install curl, gzip and coreutils. The distribution includes Qt, `grigdesk-ctl` and
  the components you select. You do not need a system installation of Node.js or npm.
- The client needs a graphical session and the system libraries for OpenGL, EGL,
  X11/XCB, Wayland, D-Bus and PulseAudio. Installing the .deb with apt brings in
  these dependencies automatically. The AppImage normally mounts with FUSE.
  If mounting is unavailable, run `APPIMAGE_EXTRACT_AND_RUN=1 grigdesk` from a terminal
  in that session. The server can run without a display.
- Before replacing an installation, finish active work and [back up your data](data-and-backups.md).
  See [Updates](updates.md) if you are migrating from an earlier format.

## Installing from the website on Linux

1. Download `grigdesk-install` from [GrigDesk](https://grigdesk.com) or a verified
   project release. This method requires an internet connection.
2. In a terminal, open the download directory and run `sh ./grigdesk-install`.
3. Choose a mode. `local` installs the client and server on this computer,
   `remote` installs the client alone, and `server` installs the server alone.
4. Choose separate program and data directories. Check the version, paths and
   download size. After confirmation, the installer verifies file sizes, checksums
   and the release signature.
5. Open GrigDesk from the applications menu or run `grigdesk`. If `~/.local/bin`
   is outside your `PATH`, run `~/.local/bin/grigdesk`. For a server installation,
   run `grigdesk-ctl server start --wait`.

When installing over SSH, you can supply the mode and paths in advance. This example
installs a standalone server.

```sh
sh ./grigdesk-install --yes --mode server --root "$HOME/.local/lib/grigdesk" --data-home "$HOME/.grigdesk"
```

Use absolute paths with `--root`, `--data-home`, `--user-data`, `--bin-dir`,
`--applications-dir` and `--unit-dir`. The `--launch` flag opens a window immediately
after a `local` or `remote` installation. The `--user-data` option sets the folder for the
installed client's machine list. It defaults to `$XDG_CONFIG_HOME/GrigDesk` or
`~/.config/GrigDesk` if the variable is unset. Configure access to external agents separately.

## Offline ZIP and .deb for Linux x64

If the release includes offline packages, download one and install the system
dependencies before disconnecting.

- **ZIP**. Extract `grigdesk-X.Y.Z-linux-x64-offline.zip`, enter the extracted
  directory and run `sh ./grigdesk-install --source-dir "$PWD"` without sudo.
- **Debian and Ubuntu**. Run `sudo apt install ./grigdesk_X.Y.Z_amd64.deb`.
  Open GrigDesk from the applications menu as your regular user. The first launch
  installs the application in your profile. The dev channel network .deb requires
  internet access. Removing the system package preserves your user installation and data.

## How to change or remove an installation

Finish active tasks, close GrigDesk and stop the local server for this installation.
[Back up your data](data-and-backups.md) outside the application folders.
Run the installer as the user who installed GrigDesk.

- On Windows, open the GrigDesk setup executable and keep the original program folder.
  If another program is reading the client or server executable, setup waits up to two seconds.
  If setup still asks you to close GrigDesk, check that the client and the server for this
  installation have stopped, then try again.
- On macOS, open **Install GrigDesk** from the DMG.
- On Linux, run `sh ./grigdesk-install`. Add `--root /absolute/path` for a custom
  location. For an extracted ZIP, add `--source-dir "$PWD"`.
  For a .deb installation, open **Manage GrigDesk** in the applications menu
  or run `/usr/bin/grigdesk --manage` without sudo.

When the installer finds the application, select an action.

1. **Update GrigDesk** keeps the current components. Use the installer for the new release.
   On Linux, [finish the update](updates.md) with a separate command.
2. **Repair installation** restores program files from the same release.
3. **Change components** lets you select Local, Remote or Server while keeping your data.
   Use the installer for the currently installed release.
4. **Uninstall GrigDesk and keep data** removes the program and shortcuts.
   Use this option if you plan to reinstall GrigDesk.
5. **Uninstall GrigDesk and delete data** also removes local data.
   Review the paths and type `DELETE` only after verifying your backup.
   History, attachments and settings in the deleted folders cannot be recovered.

Other GrigDesk installations on this computer may share these folders.
Remote servers and projects outside the listed folders are unaffected.
Cleanup only affects the components currently installed. For example, after
switching from Local to Remote, the local server's data is preserved.
On Windows and macOS, cleanup covers the default locations of the installed components.
Manually moved data and the device key in the system key store are preserved.
On Linux, the installer tracks data and profile folders assigned to this installation.
If ownership cannot be verified, uninstall and keep the data.
If an update is ready, uninstalling while keeping data asks for separate permission
to discard the staged update. Declining cancels the uninstall. If you have already
confirmed the update, [finish it](updates.md) first.
The system .deb package remains installed. Remove it separately with your package
manager to prevent reinstallation the next time you launch GrigDesk.

## Building from source

In a fresh Linux checkout, build the utilities from the project root using Go 1.27.4.

```sh
bash tools/build-go-utilities.sh "$PWD/bin/utilities"
```

If `grigdesk-ctl` is missing from PATH or points to a different installation, use
`bin/utilities/ctl` from this checkout. To build through the menu, run
`grigdesk-ctl` in a terminal and select Build → Qt client. Use the arrow
keys to move, Enter to open an item, and Esc to go back. Ctrl+C cancels the build.
You can also run the commands directly.

```sh
grigdesk-ctl build qt
grigdesk-ctl open
```

Install CMake, Ninja, a C++17 compiler, Go with cgo, OpenGL headers, and Qt 6.9+
with Quick, Concurrent and DBus. Set `CMAKE_PREFIX_PATH` for an external SDK.
For a project toolchain, place CMake or a wrapper at `bin/qt-toolchain/bin/cmake`.
The `build window` command builds the same client. Both `open` and `open-qt` use
the local port from the `ctl` settings. To try the interface offline,
run `bin/qt-client/grigdesk-qt --demo`. To update the shortcuts for this checkout in
the applications menu and on the desktop, run `bash deploy/shortcut.sh install`.

## Checking a candidate from source

On Linux x64, the Distribution menu can build a Linux x64 candidate or a debug
Android APK. The Linux build prints a UUID and a log path. The APK option runs
the same build as `grigdesk-ctl build apk`. AppImage builds also require
`mksquashfs` and the pinned AppImage runtime. You can restart an interrupted build.

Use `grigdesk-ctl dist check --local-run <UUID>` to check a local candidate against its
build record. For an official package, run `grigdesk-ctl dist check --from /artifact/directory`.
The check uses three temporary profiles. If signature verification fails, keep the log
and obtain a fresh package from a trusted source.

## Android

1. Choose an APK for Android 11 or later. Most recent phones use ARM64.
   A separate build is available for x86_64 devices.
   In a GrigDesk release, look for a file ending in `-android-arm64.apk` or
   `-android-x86_64.apk`. The filename includes the GrigDesk release number.
   Android settings show the Qt client version, so the two numbers can differ.
2. If building from source on Linux, run `tools/mobile doctor` to check your tools.
   Run `grigdesk-ctl build apk` for ARM64 or `GRIGDESK_ANDROID_ABI=x86_64 grigdesk-ctl build apk`
   for x86_64. The command prints the path to the completed APK.
3. Open the APK on your device, verify its source and install GrigDesk.
   Open [connections](connections.md) and scan the QR code on a trusted computer
   or paste the pairing string.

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

When you start dictation, Android asks for microphone access. You can still type
messages if you decline.

The standard APK connects to a computer. A separate experimental build starts
a local server on the device when you open the window. Initial startup can take
up to two minutes.

## GrigDesk Qt client

On Linux the installed client keeps settings, drafts and machines in the `qt` folder
of its window profile. To see the technical Qt build number in the `0.3.x` series,
run `grigdesk --version` or open Settings → About. In a checkout, use
`bin/qt-client/grigdesk-qt --version`. To see the product release, run `grigdesk-ctl status --json`.
The `--lang ru|en` option applies to this launch only.

Press F1 or open Help from Settings. Type a few search words and select an article.
In a narrow window, the back arrow returns to the list. When connected, you see
the selected server's guide. Demo mode uses the guide bundled with the app.

Open the client normally. On Linux with a local GrigDesk server installed, wait for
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

Select **+** and [start typing](chats.md#before-you-begin) while GrigDesk checks agents.
You can change the model and workspace after the chat opens. You can pin, archive and restore chats.
When you reopen the same chat on the same connection, Qt restores your
[draft text](chats.md) on this device. Attach any files again.

Select a [pipeline count in the top bar](pipelines.md#pipeline-counts-in-the-qt-top-bar)
to see tasks in that state. Select the pipeline icon to open the full queue.

After you connect, the top bar shows installed or available chat providers. Installed
providers stay visible before sign-in and during a temporary model catalog outage.
Tripo appears once you configure its key, even though it has no chat models.
When you reconnect, GrigDesk shows the last list of icons and models for this computer
if it is less than 24 hours old. The server refreshes the list in the background.
Hover over the icons to check progress. A temporary error leaves the previous list visible.
GrigDesk checks the selected model for a new chat in the background. On the first connection the list appears
after the check. If it stays empty,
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
to change its width. The app remembers each panel’s size. Double-click an edge to restore its default.
On Linux, Windows, and macOS, select **Open in a separate window**.
Close the window to dock the same tool with its search intact.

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

Open **SSH** on the right (Ctrl+Shift+4). On **Servers**, select a saved connection
in its project group. On **Sessions**, select an open terminal to resume it.
Search works across both tabs. A green terminal icon beside a server means you can
resume a session or choose from several numbered sessions. Select + in the server row
to start another session. In a narrow panel, the arrow above the terminal returns
to the list and keeps the session open.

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
Access is off by default. Once enabled, review commands in the chat or via the notification
bell. Turn on **Skip confirmations** below the terminal to run commands immediately.
Revoking access or starting a new session resets this setting.

Choose Insert into SSH below a shell snippet in an agent reply. If the snippet has several
lines, select one by its number and text. Review the session and command. Press Enter
or choose Insert to paste the line into the terminal. Press Enter in the terminal
to run the command. Repeat for the next command.
Ctrl+Shift+V previews clipboard text, which must be a single line. Use the search icon or
Ctrl+Shift+F to search terminal output. Select text and press Ctrl+Shift+C to copy it
or choose Add to draft to quote it in a chat. Check the recipient and remove secrets
before sending. You can undo the insertion until the next edit to the draft text.

In [Databases](plugins.md) on the right, choose a driver, connect directly or over SSH,
and open tables and queries in tabs. Select the current database card to switch
connections. With Agent access, choose a chat and a duration for schema requests.
Turn on Read data to allow read requests. You approve execution and sharing fields
separately. Demo lets you try both steps offline using sample data.

To choose the local port for one launch on Linux, run `grigdesk --local 8140`
with your own port. To explore the installed client offline, run `grigdesk --demo`.
In a source checkout, use `bin/qt-client/grigdesk-qt` with the same arguments.
Demo changes last until you close the window. It displays attachment names only
and does not run agents.

Before sending, check the selected computer, model, permissions, task and working directory.
Changes affect chats and tasks. Other participants can see your task comments.
Agent replies, including those in task discussions, and context compaction can use quota.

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
buttons, SSH tabs, notification, loading and error states only affect this page. Appearance changes
preview throughout the window. Select Apply to save them on this device. The count at the
bottom opens [change review](settings.md). Cancel discards the draft. Closing with × or
Esc asks for confirmation if you have unsaved changes.

Use Chats to set the font size, conversation width,
model labels, previews and send shortcut. Under Side menus, select a side, use the arrows
to reorder buttons and the check marks to hide them. You can hide the Terminal button.
Its position is fixed.

On Linux, Windows, and macOS, the window controls are part of the GrigDesk top bar by default.
Drag an empty area of the bar to move the window, or double-click it to maximize or restore it.
Drag an edge or corner to resize it. Closing a detached tool returns it to the main window.
You can switch to the system window frame in [appearance settings](settings.md).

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
