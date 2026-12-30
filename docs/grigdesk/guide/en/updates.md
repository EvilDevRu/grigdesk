# Updates and recovery

Save your work and [back up your data](data-and-backups.md) before changing versions.
Run `grigdesk-ctl status --json` on the computer with the installed application.
The `mode` field identifies the components on that computer.

## Qt client and local server

In Settings → System, the client displays the version of the selected server.
You can request fresh information for a local machine. To see the version of the
window itself, open About or run `grigdesk --version`.

- In `local` mode, the window and local server move to a new version together.
  A standalone server update will return `pair_update_required`.
- In `remote` mode, this computer has only the client. The owner of the remote
  server handles updates on that machine.
- In `local` mode, prepare the update with the installer. Once the job reaches `ready`,
  finish active tasks, close the window and run `grigdesk --apply-update`. The command
  restarts the server and opens the new window. Closing Qt alone keeps the current
  version. The command is unavailable in `remote` mode.

Running a verified installer again with the same paths and mode checks your installation.
For a newer version it can prepare files and leave a job in the `ready` state.
For offline packages, keep the release directory and pass `--source-dir "$PWD"`.
Avoid copying files directly over the application.

## Standalone server

For `server` mode, run the following commands on the server computer. The `release`
channel carries stable versions, and `dev` carries development builds. When no job is
active, select a channel with `grigdesk-ctl server update-channel release` or
`grigdesk-ctl server update-channel dev`.

1. Check for an available release with `grigdesk-ctl server check-updates --json`.
2. Run `grigdesk-ctl server update --json` to prepare it and check that the job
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

To upgrade from Linux 0.2.0, choose a newer published release and keep your existing
installation mode. Packages marked `rehearsal` use temporary signing keys and cannot
upgrade this installation.

Upgrading the `.deb` package with APT leaves the installation in your user profile unchanged.
To migrate a local client and server from 0.2.0, install the new stable `.deb`, close the window
and stop the server. Then run this command as your regular user, without `sudo`.

```sh
sh /usr/lib/grigdesk/grigdesk-install --mode local --source-dir /usr/lib/grigdesk --migrate-to-go
```

Before confirming, check the target version and the current versions of the client (`desktop`)
and server (`server`). In `remote` or `server` mode, only the installed component appears.
If you decline the switch, the existing installation stays in place.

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
