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
  can reach. In the full GrigDesk app on Android, select Add machine and scan the QR code
  or paste the pairing string. Keep the menu open until it says “Phone connected”.
  This means the server has confirmed that this phone signed in.
- **Computer or GrigDesk Qt on Android.** Choose Computer, name the new device
  and check that it can reach the server address. Select Create pairing string,
  then Copy pairing string. This method requires direct access. Check the connection
  on the new device.

The code is valid for ten minutes and can be used once. Share it only with your own device.
Closing the menu, switching machines or losing the connection hides the code.
It does not revoke the code on the server or clear the clipboard. Request a new code
if it expires. To revoke access for a paired device, open Settings → Connections → Devices.

### Add a machine to this client

Select Add machine. If only the client is installed, pairing opens automatically on first launch.

1. Copy the computer pairing string from the machine menu in Qt. You can also get it
   in the main app under Server access → Connect computer.
2. In GrigDesk Qt, click Paste pairing string or press Ctrl+V. Verify the address
   with the server owner and click Connect. Use the same direct pairing option in Qt
   on Android. Pasting leaves the string in the clipboard.
   This build does not support QR scanning or relay connections.
3. Check the machine name in the top bar. Click it to switch computers or view the address
   in Connection details. Computers with the same name appear by address.
   If an operation is in progress, wait for it to finish first.

The client returns to your chosen machine on the next launch. If it is unavailable,
you can select another machine or click Another computer during the background check.
If the local server times out, the message stays visible during background checks.
Click Retry to request another start.

When a connection drops, the open chat and draft stay in place.
Wait for recovery or click Reconnect in the machine menu. Check the
history before sending again. If the server no longer recognizes the device,
obtain a new pairing string. If access was revoked, contact the server owner or choose
another computer. A revoked certificate cannot be reused.

Reconnect is disabled while dictation is recording. You can close the menu while waiting
for the server. If Qt started the Linux server itself, Restart in the server settings starts
a new server process while the window is open. Startup output goes to
`state/grigdesk-server.log` in the data folder or to the path set in `GRIGDESK_LOG`.
You can close the startup window from the splash screen.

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
If the job is waiting for DNS or VPN, fix the connection and choose Check.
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
