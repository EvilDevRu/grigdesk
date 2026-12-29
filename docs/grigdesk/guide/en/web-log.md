# Window log and diagnostics

If the window cannot connect or an action fails, note the computer, the time
and the steps you took. The Qt client and the selected server may have different versions.

## What to do

1. Check the computer name in the header. Open Settings → About and note the client version.
2. If connected, open Settings → System → Diagnostics. Adjust Diagnostic logging
   if needed and apply the settings.
3. Repeat the action once and note the time and time zone. Save the exact error message.
   Restore the previous logging level.
4. For a local Linux server, check `state/grigdesk-server.log` under the data directory.
   If `GRIGDESK_LOG` is configured, use its path. For a remote machine, check that server's log.

## Result

The server records turn outcomes, accepted stop requests and agent catalog changes.
With diagnostics enabled, a failed turn can also include the agent, model and error code.
Share only the relevant excerpt. Remove keys, pairing strings, personal addresses
and private conversations first.

## Limits and recovery

Previous installations may have web client logs in `state/web-log`.
From the source checkout, use `node server/scripts/web-log.mjs --day YYYY-MM-DD --json`
with the UTC date. These records belong to the earlier client.
For a Qt startup failure, include the operating system, client version and visible error message.

## Related articles

[Troubleshooting](troubleshooting.md) · [Settings](settings.md) · [Connections](connections.md)
