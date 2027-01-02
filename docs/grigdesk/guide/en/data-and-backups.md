# Data and backups

The program, server data and client window settings are stored separately.
A backup must cover every location you use.

## Before you begin

Identify the selected machine and its actual data folder. The default is `~/.grigdesk`;
explicit configuration may choose another path.

## Data folder layout

Paths are relative to the data folder; the `GRIGDESK_HOME` environment variable selects another folder.
Folders are created on demand: a missing folder means the feature has not been used yet.

| Folder | Contents |
| --- | --- |
| `.env` | Machine settings and executor keys |
| `chats/` | Conversation history and attachments (see below) |
| `state/` | Server state: settings, model registry, sessions and keys, SSH/DB profiles, logs, plugin data, speech and presentation resources |
| `artifacts/` | Agent working folder: snapshots, dumps, scripts and verification reports |
| `factory/` | Pipeline: engine state and executor homes, routes, drafts and historical task assessments |
| `qwen-runtime/` | Qwen session homes: memory and executor session bindings |
| `runtimes/` | Standalone server and DeepSeek delivery caches |
| `dev/android/` | Android SDK, Java, Android settings, Gradle, and source build downloads |
| `profiles/` | Factory project profiles (binary delivery) |
| `plugins/` | Installed user plugins; working data lives in `state/plugins/` |
| `drivers/`, `db-engines/` | External tracker drivers and database engines |
| `telegram/`, `github/` | Inbox archives and account settings; tokens live in `state/` |
| `mobile/` | Phone access: TLS keys, devices, relays |
| `3d/` | Library of the 3D section |
| `browser/`, `provider-cli-leases/` | Browser relay socket and external CLI executor leases. With a long data folder path, the socket uses a private temporary folder |

The server stores conversations, drafts and chat settings in SQLite. Back up
the entire `chats/` folder, including hidden files, journals, attachments
and session bindings. Copying `history.sqlite` alone can lose recent changes.
Use the chat list and search on the correct server to find a conversation.
Reading someone else's conversations requires explicit permission.

New attachments go in `chats/attachments/YYYY-MM/` by UTC upload month.
Older attachments stay directly in `chats/attachments/` and their existing links still work.

For the installed Linux Qt client, back up `computers.json` from the
[machine list folder](installation.md) separately. It contains machine names, addresses,
public fingerprints and your selection. The system secret service holds device keys.
On a new computer, you may need to [pair again](connections.md).

## What to do

1. Finish agent turns, recordings, installations and jobs. Stop processes using the data through
   their owner's normal controls.
2. Copy the entire data folder with permissions: machine settings, history, attachments, device pairings,
   inbox archives, plugins and their state, models and artifacts.
3. Back up repositories, executor homes, factory state and route catalogs separately; these may live outside
   GrigDesk's folder. Include window settings and the selected server when migrating the client.
4. Verify the backup is readable and restrict access: it contains keys and conversations.
5. Restore with processes stopped. Restore consistent folders and permissions, start one server instance
   and verify the machine and history.

## Updating the conversation database

If your server already stores conversations in SQLite, you do not need to
run migration commands for each update. Make a full backup before updating.
The server applies the changes included in the new release at startup, even
if you skipped several releases.

If the disk ran out of space, free up space outside the chat folder and start
the server again. Uncommitted schema changes roll back. If you see
`history_schema`, check whether the server supports this database version.
Rolling back the program leaves a completed database upgrade in place.
Keep your latest history and start a compatible server version.

## Moving chat history during an update

If the old server stored monthly JSON files, transfer the history before
starting the new server. An empty installation needs no transfer.

If you connect from a phone, the server administrator handles the transfer.
Finish the transfer before opening the app. A program rollback leaves the data folder unchanged,
so returning to JSON requires an export.

1. Finish active turns and stop the server. Keep an independent full backup.
   Rehearse the transfer on a copy.
2. Have the administrator run `chat-storage` in `dry-run` mode on the `chats`
   folder. Check the conversation count, free space and errors. If the check
   fails, keep the originals in place and investigate. For `unknown_layout`,
   select the folder that contains the monthly folders. Its parent and a single
   month folder cannot be used. Do not remove or move individual files.
   For `missing_archive`, check whether hidden files were included.
   Preserve all journals and restore the complete folder from a single consistent backup.
3. You can resume an interrupted `migrate` by running it again. Wait for
   `verify` to succeed before starting the server. Check `attachments` even after
   a successful run. If `missing` or `unidentified` is above zero, compare the
   attachments folder with your original. These counts cover unavailable files
   and old links without file IDs. Keep `.history-v2/legacy`.
   It contains the original conversations, including any you delete later.
4. Start one new server. Check recent replies, earlier messages, search and
   attachments. Do not open the same folder with the old version.
5. If you have new messages and need to roll back, stop the server and make
   a fresh `backup`. Use `export` to write the current history to a separate
   folder for the previous release. Check the export before switching.
   Keep the full new backup. The old release can show only agent actions
   included in the saved message windows. The `projection.stepsOutsideWindows`
   field in the `export` report counts actions outside all these windows.

## Result

You have a consistent copy of working data, rather than program binaries alone.

## Artifacts from new turns

On Linux, GrigDesk creates `artifacts/chat-runs/projects/<project>/<run>/` in the shared
data folder outside Git. Runs without a project go directly into `artifacts/chat-runs/`.
Links in the conversation keep working after the temporary checkout is removed while the file still exists.

New runs give the agent separate locations for results (`results/`), temporary data (`tmp/`)
and reproducible caches. Compatible runs in the same project can share a cache.
Keep important files in the results folder and back them up. Executors that cannot use a
run directory continue to use the previous layout.

If the agent shares a path to a file in its own `tmp/` folder, GrigDesk keeps
that run for manual review. This also applies to intermediate replies in long
conversations. Save any files you need before deleting the run manually.

By default, GrigDesk clears temporary data and local caches 24 hours after a run finishes.
After 90 days it can delete the run folder along with its results. Unclassified files from
older runs remain available for manual review. To keep an entire run, create an empty
`.keep` file in the run folder, ask the agent to pin the run or pin it in the terminal.

## Free space on the machine

Click CPU or RAM in the Qt header. The [resource panel](settings.md) shows the selected
machine's partitions and their free space. Look for “· GrigDesk” beside the partition with
the data folder. The artifacts directory can be on a different partition.
The [storage settings](settings.md#storage) show the volume holding your artifacts.

## Automatic cleanup

Open **Settings → Server → Storage → Auto cleanup**. Checks are on by default.
The server checks at startup, hourly, and five minutes after the first run in a batch
finishes. Active, pinned and protected folders are skipped.

- Retention for temporary files and local caches (24 hours) and results (90 days)
  starts when a run ends. Set either to 0 to disable that expiry. When results expire,
  the server can delete the entire managed folder.
- When temporary files and caches exceed 80 GiB, the server tries to reduce them to
  60 GiB. The lower threshold must be below the upper one. Set both to 0 to disable.
- If free space falls below 50 GiB, temporary files and caches may also be removed
  early. Set this threshold to 0 to disable. Low space does not shorten retention for
  results. Overview shows a warning if the server could not free enough space.
- Cleanup of interrupted runs is **off by default**. If you enable and confirm it,
  the server can delete the entire unclosed folder, including its results. The chat
  must have a verified outcome for that run. Both the outcome and the last file change
  must be older than the retention period. The default is 7 days and the minimum is
  one day. Folders without a clear outcome stay on disk.

## Clean up in Settings

1. Save important files elsewhere. Under **Storage → Overview**, select **Measure usage**.
   Opening the window does not scan the disk. Other includes older unclassified files.
2. Under **Manual cleanup**, choose a category and set **Older than (days)**.
   The initial value is 14. Enter a whole number up to 3650. The selection includes
   all projects and runs outside projects. Age is measured from run completion,
   so an old folder can contain recently changed files.
   - **Temporary files** and **Cache** keep results. The server checks the selected
     category, skips pinned runs and leaves the contents of `results/` unread.
     Zero includes all ages.
   - **Interrupted runs** removes entire folders. Both the verified outcome and the last
     file change must be older than the selected age. Zero means one hour.
   - **Completed runs with results** requires at least one day. The server removes
     entire folders, including images and other results. The shared cache stays on disk.
3. Select **Preview cleanup**. Review the folder count and estimated space to be freed.
   If the server is still preparing a preview for another window or an earlier session,
   wait for the button to become available again. The overview refreshes automatically.
   If the previous preview is unavailable, request a new one. A preview never deletes files.
   If there are read errors, the preview covers only the folders the server could check.
   If none qualify, you will see the error count without a **Clean up now** button.
   Check access to folders in the selected category on the server and preview again.
   The overall usage measurement can still be incomplete if other folders are inaccessible.
   Select **Cancel** to change the age or category. To limit cleanup to one project or specific
   folders, use the server terminal.
4. Select **Clean up now** and confirm irreversible deletion. The chat stays available.
   Links to deleted files will stop working. The server checks again and skips changed
   folders. If the connection drops, refresh and check the last manual cleanup before
   trying again. Measure again for a new breakdown.

## Find what takes up space

Run `grigdesk-ctl artifacts-cleanup --inventory` to see disk usage by category and the
20 largest entries. Add `--topic <name>` to inspect one top-level directory, or
`--json` for the full list in bytes.

The inventory counts allocated disk blocks. It runs without deleting files or
filtering by age. If some directories cannot be read, the report shows the measured
size so far and the read errors. A large scan can take a few minutes. Press Ctrl+C for a partial report.

## Clean up from the terminal

Selecting folders requires a running local GrigDesk server on Linux. Use `--inventory`
offline. Back up any files you need. Deletion is permanent. The chat stays in your
history, but links to deleted files will stop working.

### Choose folders in the menu

1. Run `grigdesk-ctl` and choose **Artifacts cleanup**.
2. Choose **Chat runs**, then a project, an action and a chat. Start with **Delete
   temporary files** to keep results. For builds, choose **Old builds and other folders**.
   After a crash, choose **Interrupted chat runs**, then a project and a chat.
3. Press Enter to toggle individual folders. You can select up to 5,000 folders
   at once. Press V or choose **Review selection**.
4. Check the action, artifacts folder, paths and space estimate. Scroll through details
   with PgUp/PgDn. **Cancel** is selected by default. Use the arrow keys to select the
   action and press Enter to apply it. Press Esc to return to your selection.

### Preview from the command line

In this version, commands without `--apply` only preview the selection. Keep the explicit
`--dry-run` flag when previewing with an older client. Substitute your project ID below.

```bash
grigdesk-ctl artifacts-cleanup --chat-runs --project <id> --temporary --dry-run
grigdesk-ctl artifacts-cleanup --dry-run --older-than 7d --json
grigdesk-ctl artifacts-cleanup --chat-runs --interrupted --dry-run
```

- In the first command, `--temporary` selects only `tmp/` in new runs. Replace it with
  `--cache` for caches, `--pin` to protect runs or `--unpin` to remove the marker.
  With `--temporary` or `--cache`, the reported size covers only the selected category.
  **Omitting the action flag selects entire run folders, including results.**
  Older runs have no separate temporary folders. You can pin them or delete them in full.
- Replace the project filter with `--no-project` for unassigned chats. Omit both filters to
  include all projects and unassigned chats. Use `--run <name>` for a single run or shared
  cache. Copy the last component of the path, including the `run-` or `cache-` prefix.
- The second command previews old builds and other folders outside `chat-runs`.
  To select one folder, use `--artifact <relative path from the report>`. Repeat
  `--artifact` or `--run` with different names in the corresponding mode to select several.
- The third command previews interrupted runs only. The default and minimum age is
  one hour. Add `--older-than 7d` to limit the preview to older runs. Only entire
  run folders can be deleted. Shared project caches are excluded.
- `--older-than` accepts whole minutes `m`, hours `h` or days `d`. The defaults include
  all finished runs in regular cleanup and builds older than 7 days. `--keep-generations 3` keeps the three
  most recent test cache generations.

To apply your selection, repeat the same command with the same filters and replace
`--dry-run` with `--apply <code from the report>`. With `--json`, find the code in
`confirmation`. If the folders have changed, review a new preview.

Check the result and reasons for skipped folders. Busy and pinned folders are protected
from deletion. Ctrl+C cancels a preview. Once you submit a request, the server can keep
working even if you close the terminal. Get a fresh preview before retrying.
Free disk space may take time to update.

## Limits and recovery

Restore the entire `chats/` folder while the server is stopped. Keep the older steering
and reply journals with the history. At startup the server checks which turns the remaining
results belong to. If it reports skipped records, preserve the original files, check the
history and pause new writes until you understand the cause.

One folder cannot cover all backups: the factory and external executors have their own homes.
Server generation caches do not replace history. Do not remove live process locks.
Old absolute attachment links may require their original locations.

## Related articles

[Updates](updates.md) · [Working folder](chat-workdir.md) · [Connections](connections.md) · [Pipelines](pipelines.md) · [Routes](routes.md)
