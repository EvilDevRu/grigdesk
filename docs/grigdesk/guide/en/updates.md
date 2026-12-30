# Updates and recovery

Save your work and [back up your data](data-and-backups.md) before changing versions.
On Windows and macOS, launch the new installer and choose **Update GrigDesk**.
Use the installer for the current version to repair or change components.
The [installation guide](installation.md) covers all five actions.

The commands below apply to Linux. Run `grigdesk-ctl status --json`.
The `mode` field identifies the components on that computer.

## Qt client and local server

In Settings → System, the client displays the version of the selected server.
You can request fresh information for a local machine. To see the version of the
window itself, open About or run `grigdesk --version`.

- In `local` mode, the window and local server move to a new version together.
  A standalone server update will return `pair_update_required`.
- In `remote` mode only the client changes. Select a paired computer and check
  that it is reachable. The client checks API compatibility before switching.
  If the connection fails, reconnect and retry. The remote server keeps running.

Run the new installer and choose **Update GrigDesk**. In the terminal, you can
run `sh ./grigdesk-install --action update` directly. For an offline package,
add `--source-dir "$PWD"`. The installer verifies the files for an existing version
or prepares an update for a newer release. Once the job reaches `ready`, finish active
tasks, close the window and run `grigdesk --apply-update`. In Local mode, the command
restarts the local server. A new window opens in both modes. Closing Qt alone
keeps the current version.

If the older Remote client only supports `--apply-update` in Local mode, back up
your data and [uninstall while keeping your data](installation.md). If an update
is ready, confirm separately that you want to discard it. Install the new release
in Remote mode using the original profile directory. If the update has already
started, complete it or run recovery first.

## Standalone server

For `server` mode, run the following commands on the server computer. The `release`
channel carries stable versions, and `dev` carries development builds. When no job is
active, select a channel with `grigdesk-ctl server update-channel release` or
`grigdesk-ctl server update-channel dev`.

1. Check for an available release with `grigdesk-ctl server check-updates --json`.
2. Run `grigdesk-ctl server update --json` or choose Update in the installer. Check that the job
   reaches `ready`.
3. When you can interrupt work, run `grigdesk-ctl server resume-update --restart`.
   This option authorizes stopping the server and applying the release.
4. Check `grigdesk-ctl server update-status --json`. If the server is still stopped,
   run `grigdesk-ctl server start --wait` and check the status again.

## Migrating to Go and recovering an update

A v3 release includes `control.tar.gz` with `grigdesk-ctl`. To migrate from an older
installation format, close its window and stop its server first. Pass `--migrate-to-go`
to the installer. Unattended migration also requires `--yes --expected-current-sha <sha256>`
with the checksum of the original `current.json`.

Run `grigdesk-ctl server update-status --json` to view the installed version and job.
The `applied_not_started` state means that the new generation is selected and still
needs to confirm startup. Open GrigDesk normally. Once Qt loads the interface,
the maintenance program checks that the window belongs to the selected release.
For a local pair, it also verifies the server. Success changes the state to `completed`.

If an approved switch was interrupted, run `grigdesk-ctl recover-update --job <uuid> --json`
with the job ID from the status. If the signature, lock or version check fails, keep
the job log in `update/<uuid>`. Leave registration files and previous generations
in place. Replacing `current.json` manually can break the installation.

Android updates separately. After updating a source checkout, rebuild the client
with `grigdesk-ctl build qt`.

## Related articles

[Installation](installation.md) · [Backups](data-and-backups.md) · [Troubleshooting](troubleshooting.md)
