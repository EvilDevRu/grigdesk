# Getting started

GrigDesk brings together agent conversations, projects and task execution. First choose a machine:
its server stores the data and performs actions.

## Before you begin

[Install GrigDesk](installation.md). One agent is enough for your first chat.
You can start without a task tracker or pipeline.

The [Qt client](installation.md#grigdesk-qt-client) is a separate build for Linux and Android.
On Linux it can start an installed local server. On Android or a computer with only the client,
[connect to the machine with your projects](connections.md).

## What to do

1. Open GrigDesk from the applications menu on Linux or the Start menu on Windows.
   On macOS, run `grigdesk-ctl open` in Terminal. On Android, tap the app icon.
   For a portable Linux package, open `GrigDesk` in the extracted folder.
2. Check the saved machine selection. A remote machine stays selected until you change it;
   a new local server does not replace it automatically.
3. Open Settings and follow the setup instructions for your agent. Sign in or enter an API key
   as required by the provider.
4. Register a working copy in Projects if you will work with code. Create a conversation in Chats
   and check its model, permissions and working folder.
5. Send a small request. If the agent asks for permission, read the exact action before answering.

On desktop, startup shows a compact burgundy splash with layered relief and the GrigDesk name.
The lower-left status describes loading, checking, starting or preparing the server, or waiting for VPN.
The workspace then opens. Errors and long waits show a reason and let you choose a machine.

On Linux, GrigDesk Qt centers the splash screen and hides the window controls during startup.
On Wayland, the system chooses the window position.

When the Qt client starts on Android, the swift appears in your accent color at the center of the screen.
If the connection takes more than half a second, the GrigDesk name, waves in your
[device theme](settings.md) and connection status appear. The workspace opens as soon
as you connect. Returning to the open app skips the splash. If your phone or tablet
has no saved machine, [connect your computer](connections.md) using a QR code or pairing string.

## Result

The machine is connected and an executor selected. Replies and completed actions appear in the conversation.
Reading built-in help does not call a model.

On a wide screen, section icons are on the left. Unselected icons share a muted grey-blue colour;
the numbers below them show each section's state. Menus use flat rows: hover and keyboard focus
highlight a row, dangerous actions stay red, and a thin border surrounds the whole panel.

In the Qt client, a soft glow behind the swift at the top left fades to the right.
The logo and glow use your [accent color](settings.md). Both disappear when space is tight
to make room for the controls.
By default, Chats appears between Board and Sandboxes in the Qt client's left menu.
Search for tasks, projects and chats just below the list heading.
In a narrow window, open Sections and Tools at the bottom. In a wide window, expand
a tool on the right and use the same button to bring it back alongside the chat.

## Limits and recovery

A missing executor or key does not mean data was lost. Correct the settings and check readiness again.
Do not start a second server using the same data folder.

## Related articles

[Installation](installation.md) · [Conversations](chats.md) · [Connections](connections.md) · [Troubleshooting](troubleshooting.md)
