# Machines and connections

Desktop and Android applications share an interface; the selected machine performs actions.

## Before you begin

For remote work the server must be running and reachable through the configured direct or relay route.
Install the full Android application separately.

## What to do

1. Open machines and select the local installation or add a remote one.
2. On the server, choose Connect device in the top bar or in Server access.
   Use the QR code or click the copy icon next to the pairing string.
   For direct pairing with the desktop app, choose Connect computer in the device list.
3. Scan/paste it in the client, verify the machine and confirm.
4. Wait for connection. After temporary failure, Connect now and inspect route status.
5. Revoke devices on the server when needed. Revoking the current device disconnects it.

The server saves its certificate when direct access is first enabled. After an update,
the app uses the existing pairing and the saved server certificate.

In the Android probe APK, select **This device** and choose **Connect now** to restart
the local server if its process has exited. The workspace opens when the server is ready.

## Connecting in GrigDesk Qt

On Linux with a local server installed, the client opens it automatically on first launch.
Click the machine name in the top bar, or the computer icon in a narrow window.
Hover over the button to see the full name if it is shortened.
Use the top of the menu to grant another device access to this machine.
Use the bottom of the menu to switch machines in this client.

### Pair a device with the selected machine

Check the machine name and make sure it is online. You can also invite a device from
a client connected to a remote machine. The new device gets access only to that machine.

- **Phone.** Choose Phone. If the server offers several networks or relays, pick one the phone
  can reach. On an Android phone or tablet, select Add machine and scan the QR code
  or paste the pairing string. Keep the menu open until the server confirms the device
  has signed in. If no route is available, Qt offers to set up a relay.
- **Computer or direct pairing by string.** Choose Computer, name the new device
  and check that it can reach the server address. Select Create pairing string,
  then Copy pairing string. This method requires direct access. Check the connection
  on the new device.

The code is valid for ten minutes and can be used once. Share it only with your own device.
Closing the menu, switching machines or losing the connection hides the code.
It does not revoke the code on the server or clear the clipboard. Request a new code
if it expires. To revoke access for a paired device, open Settings → Connections → Devices.

### Set up remote access through a VPS in Qt

Leave your home machine on. Both the home machine and your phone need access to the
relay port. The operating system chooses the route. The relay works with or without a VPN.
On a direct connection, the VPS can see your home network's public IP address.

If an earlier version showed “Waiting for VPN”, update the home server, open Remote
access, select Continue for the same job and choose Check link. You can do this
without reinstalling the relay or entering the SSH password again.

Use a VPS running Ubuntu or Debian x86-64 with systemd and glibc 2.28 or later.
Check SSH access and allow incoming connections on a free TCP port for the relay,
usually 443.

The home server selects the relay version. When run from a GrigDesk checkout on Linux x64,
it uses the local `bin/utilities/relay` file. If the file is missing or fails verification,
run `tools/relay build` from the checkout root on that machine and select Continue.
You can do this without publishing a release. An installed server uses its own
[update channel](updates.md), dev or release. When resuming an installation already
in progress, the wizard uses the saved copy of the file.

1. Select the machine name in the top bar → Remote access. If a list opens, select
   Install on a VPS. For an existing online relay, choose Show QR and pairing string.
2. Enter the IP address or `user@host` and a password, or select an SSH key file.
   The default user is root. Other users need passwordless sudo. Under Advanced, you
   can change the SSH port (22), relay port (443) and public address. Select Check VPS.
   While SSH connects, you see the address, port and a moving bar. If the connection
   times out, check the address, SSH port access from the selected machine and
   firewall rules. Select Continue to retry.
3. Compare a new SSH fingerprint with the one in the hosting panel or VPS console.
   Select Keys match only if they match. The selected GrigDesk server receives the
   credentials for this installation. Review the changes and select Install and show QR.
   During the release download and the upload to the VPS, the bar shows the amount and
   percentage transferred for that step. During extraction, service startup and connection
   checks, the label identifies the current step. You can close the menu and choose
   Remote access → Continue to return to the job. If the release has no compatible relay
   yet, wait for an update and continue the same job.
4. Once the relay is online, scan the QR code in GrigDesk on Android or paste the string
   in another Qt client. For a paired phone, go to Connection parameters → Change address
   → Update route by QR or string. Before leaving, turn off Wi-Fi on the phone and
   check the connection over mobile data.

To remove an unwanted attempt, select the trash icon next to Continue or open the
stopped attempt and select Remove from list. Check the addresses and confirm.
This removes the attempt from the Qt list for the selected machine and leaves the VPS
unchanged. The trash icon is unavailable during installation and for recovery jobs.

Only the invitation expires after ten minutes. The relay can stay in use for as long
as both machines are online. To end access through this relay on all devices, select
Disconnect relay on the home machine and confirm. Devices stay paired. The service
continues running on the VPS. Delete the VPS with your provider to end the rental.

### Add a machine to this client

Select Add machine. If only the client is installed, pairing opens automatically on first launch.
In GrigDesk Qt on Android, the scan and paste buttons appear below the illustration
or to its right in a wide landscape window. Scan the code on the computer screen.
The picture on your device is an illustration. Rotating the screen keeps the scanned
addresses in view. Scroll down if the buttons are out of sight.

1. For an Android phone or tablet, choose Phone in the computer’s machine menu.
   In GrigDesk Qt on the device, tap Scan QR code, allow camera access and point the camera at the code.
   If the camera is unavailable, copy the string below the code and select Paste pairing string.
   On Android and Linux you can also paste a direct pairing string from Computer using the button
   or Ctrl+V. Pasting leaves the string in the clipboard.
2. Verify the machine and relay addresses with the server owner and select Connect.
   Select Cancel if you do not recognize the address.
3. Check the machine name in the top bar. Click it to switch computers or view the address
   in Connection details. Computers with the same name appear by address.
   If an operation is in progress, wait for it to finish first.

The client returns to your chosen machine on the next launch. If it is unavailable,
you can select another machine or click Another computer during the background check.
On Android, tap Details to see the saved address or Retry to connect again.
If access was revoked, Retry is unavailable.
If the local server times out, the message stays visible during background checks.
Click Retry to request another start.

On Linux, after sign-in, Qt waits up to five seconds for each local server health check.
If the server is busy and misses the deadline, the window checks again automatically.
An offline indicator alone does not mean the server has stopped.

When a connection drops, the open chat and draft stay in place.
Wait for recovery or click Reconnect in the machine menu. Check the
history before sending again. If the server no longer recognizes the device,
obtain a new pairing string. If access was revoked, contact the server owner or choose
another computer. A revoked certificate cannot be reused.

Reconnect is disabled while dictation is recording. You can close the menu while waiting
for the server. If Qt started the Linux server itself, Restart in the server settings starts
a new server process while the window is open. Startup output goes to
`state/grigdesk-server.log` in the data folder or to the path set in `GRIGDESK_LOG`.
Window controls appear if the pairing form or a startup error is shown.

### Disconnecting or removing a computer in Qt

Click the machine name in the top bar. The same actions are available if sign-in fails.
If the buttons are disabled, finish any active operation or dictation and save your edits.

- **Disconnect** closes the workspace and returns to the computer list. Select the saved
  computer to reconnect. On the next normal launch, the client waits for your choice.
  Starting with `--local` explicitly opens the local server.
- **Remove from list** removes the computer from this client. For another computer,
  click the trash icon next to its name. Check the name and address and confirm.
  Removing the current computer returns you to the selection screen. Other profiles stay saved.

To add a remote computer again, get a new pairing code. To restore This computer,
choose **Connect to local server** on the pairing screen. From another computer’s
menu, choose **Add machine** to open that screen.

Both actions leave the server running and keep its data intact. To revoke device
access, open Settings → Connections → Devices on the server.

## Remote access and replacing a VPS

On the home server, open Settings → Connections → Server access → Remote access
or run `grigdesk-ctl relay setup`.
Verify the home machine: console and window share its job list, including first setup.
Enter a name, SSH address, username and password/key file.
Verify the SSH fingerprint against a trusted source, review Ubuntu/Debian x64 with systemd checks and confirm changes.
The VPS needs neither Docker nor Node.
If the wizard cannot retrieve the fingerprint, check the SSH address and whether the VPS
is reachable, then retry the check in the same job.

`grigdesk-ctl relay status` reports connection states for configured relays.
For manual installation, expand **Configure relay** on the **Server access** page,
add the relay address, and download `relay.env`. The file contains a private key.
Set its permissions to `0600`. A manually started relay listens on port 7443 by default.
To listen on port 8443, for example, add `RELAY_PORT=8443` to the file.
The setup wizard sets the port automatically. Follow the card instructions to run
`grigdesk-relay` on the relay host. Pair the phone from the shared device access page.
After channel verification, obtain QR and wait separately for the phone to connect.
You may close and later reopen the same job; do not delete configuration for a temporary connection failure.
In the console, use the arrow keys to select a job or “Use a new VPS”, then press Enter.
Typing the job number or 0 for a new VPS also works. SSH method, key trust and installation
use the same controls.
If an old job awaits fingerprint, access or installation confirmation, end that wait with its separate confirmation
before entering a new server. This does not cancel an already accepted installation.
Escape closes only the wizard and returns focus to settings.

For another VPS use Restore on new server or `grigdesk-ctl relay restore`.
The home installation keeps identity, certificates and devices.
With the same DNS/port, point DNS to the new VPS and recheck without new pairing.
For a changed address, use Connection parameters → Change address → Update route by QR or string on the phone
and confirm the selected machine's QR. Keys and trust remain.
If unavailable, update the app in place without deleting data.
If installation stops after replacing the executable on a VPS, reopen the job with Continue setup and choose
Resume installation over SSH. Verify the existing VPS host key and confirm the selected release.
If the job is waiting for DNS, point the domain to the right VPS and choose Check.
If an old job was waiting for VPN, update the home server, select Continue setup and choose Check.
Home identity and phone keys are preserved.

## Result

The client reads the selected server's data and help. Switching machines does not transfer conversations.
Window version belongs to this computer; server version belongs to the selected machine.
Update a remote server using its CLI. Connection loss never permits an automatic switch to local.

## Limits and recovery

Temporary shell unavailability preserves the machine and retries its state, with a message in the interface language.
Create expired pairings again and keep QR/strings private.
A changed server identity requires owner verification.
Selecting remote does not itself stop the local server.
A verified relay channel and connected phone are separate results: a running service and QR do not prove phone connection.
Preserve records, keys and devices during temporary failures; deleting configuration is a separate action.
Keep the previous relay identity only for a planned move from a trusted VPS.
If you suspect a VPS compromise or a leak of `relay.env`, stop using the old route.
Create a new relay on a trusted host and update device routes with a new QR code.
Restoring the old connection reuses its secrets.

## Related articles

[Getting started](getting-started.md) · [Updates](updates.md) · [Data](data-and-backups.md)
