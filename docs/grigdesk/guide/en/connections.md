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
