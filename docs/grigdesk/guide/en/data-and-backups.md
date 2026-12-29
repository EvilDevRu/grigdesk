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
| `factory/` | Pipeline: engine state and executor homes, routes and drafts, task triage |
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
The offline Windows package includes the utility. Finish the transfer before
opening the app. A Windows program rollback leaves the data folder unchanged,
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
After 90 days it can delete the run folder along with its results. Change these periods in
**Disk protection**. Existing unclassified files remain available for manual review.
To keep a run, select **Pin** in the run list, create an empty `.keep` file at the top
of the run folder or ask the agent to pin it.

## Clean up from Computer resources

On Linux, select CPU/RAM in the header, then **GrigDesk storage** on the data disk row.
The page shows the selected machine's folders and storage usage. Choose files from
finished runs, old builds and caches, or both. **All finished runs** removes the age filter.

Select **Preview** and check the folders and estimated sizes. Images from cleaned runs
keep their original paths, and the folders containing them are pinned. Links to deleted
files stop working. If all previewed folders contain only files to keep, select **Pin** to
protect them from automatic expiry. Select **Delete** when the preview includes files for
deletion. The operation continues after you close the window. Reopen it to see progress or
the report with free space and reasons for skips.
Chat history, uploaded attachments, speech and transcription are protected.

## Free space in one project today

In the web interface connected to a Linux server, open **Projects → your project → Artifacts**.
You can also open **GrigDesk storage** and select a name under **Chat artifacts by project**.
The largest projects appear first.

### By chat and run

1. Select **By run**. Expand a chat. Use **Open folder** to see names and copy the path.
   This view also works for folders with hundreds of thousands of files.
2. Choose an action. **Clear temporary files** targets only `tmp/`. **Clear cache** targets
   run and project caches. **Delete runs** removes entire folders, including results.
   Chat messages stay in place.
3. Select up to 5,000 folders. Group selection only marks eligible rows already loaded.
   Changing the action clears your selection.
4. Select **Review selection**. Compare disk usage with reclaimable space. For example, when
   two runs share a file through hard links, its blocks are freed only after the last link
   is removed. GrigDesk counts these blocks once for the entire selection.
5. Review the paths. To delete files, acknowledge the risk and select **Delete**. This mode
   skips copy verification. Check free space and any skipped folders when it finishes.

**Unpin** removes only an empty `.keep` marker at the top of a run folder. The next check
can delete an expired folder. Manual deletion requires a new preview.

GrigDesk skips folders that contain a working copy of another project or a linked Git
worktree's `.git` file. A dependency list such as `yarn.lock` by itself does not block cleanup.

### If a run was interrupted

After a crash, the chat may already contain a reply or an error even though the run
folder has no completion time. Regular and automatic cleanup skip these folders.

1. In **Artifacts**, select **Interrupted runs**. The server looks for a recorded
   turn outcome in the same chat. Both the outcome and the last change in the folder
   must be at least one hour old. If the button is missing, check the server version.
2. Check the turn outcome time and open the folder. Save any important files elsewhere.
   This action deletes **the entire folder, including results**. Links to the deleted
   files in chat messages will stop working.
3. Mark folders, select **Review selection**, check the estimate and confirm deletion.
   The server rechecks the outcome and the files. Active, pinned and unconfirmed runs
   stay on disk. Chat messages are preserved.

### By file

1. Select **Sizes only**. The report groups data by type and
   lists large files first, including files from runs completed today. This option skips
   content comparisons.
2. If you have moved results to the project, select **Verify copies**. GrigDesk compares
   file contents against the project's saved working folders. Each match includes its
   location. Large files take time to check. You can close the window and return later.
3. Choose a mode. **Safe** selects only files with an independent copy. **Selective**
   lets you choose up to 5,000 items. **Full** includes every eligible run in the snapshot,
   including images and files that may be the only copy.
4. Select **Review selection**. Check the project, estimated size and count of items without
   verified copies. Filters only change which rows are visible. The total covers all pages.
   Full cleanup or any selection without a verified copy requires an explicit acknowledgement
   of the risk. Select **Delete**. This action is under your control and uses no AI model.
5. Check the remaining volume, free space and reasons for skips. Changes to run folders or
   missing copies can reduce the amount removed. A preview is valid for 30 minutes.

Deletion is permanent. Chat links to deleted files will stop working. Back up important
results and finish editing before verification. Files in hidden, temporary or inaccessible
directories may have no reported match. GrigDesk checks matches again before removal.
Active, unfinished, pinned and unregistered runs are skipped. Files left after selective
file cleanup are protected from automatic expiry and can be reviewed again here. Working copies,
chat messages, separate attachments and pipeline runs are preserved.

## Protect the disk during a run

Go to **Artifacts → Disk protection**. The three hard limits default to zero. Zero disables
that particular limit. Enter whole numbers in GiB.

- **Disk reserve** sets the minimum free space for all projects on this machine.
- **Project quota** counts all chat artifacts for this project, including pinned files.
- **Per run** sets the space that must be available before a turn starts. GrigDesk also
  counts the unused part of space reserved for concurrent runs.

For example, 12 GiB free with an 8 GiB reserve and no other restrictions leaves 4 GiB.
A 6 GiB run requires another 2 GiB. Select **Save settings**. The limits apply to new
turns with artifact folders. If the space check fails, the turn cannot start. If GrigDesk
fails to prepare the folder, the turn continues without a dedicated artifact folder.
If a running turn reaches a limit, GrigDesk requests a stop and preserves the generated files.
Checks are periodic, so fast writes can exceed a limit. Leave headroom for the system,
pipelines and external processes that operate independently of chat.

## Configure automatic cleanup

On the same tab, find **Retention on this machine · all projects**. Disable automatic
cleanup or change retention periods here. Zero disables the corresponding expiry.
GrigDesk checks at startup, hourly and shortly after runs finish.

When eligible temporary files and caches exceed 80 GiB, GrigDesk aims to bring usage
down to 60 GiB. When free space drops below 50 GiB, it also tries to restore that
much free space. Least recently used data goes first. These checks can clear temporary
files and caches early. They preserve results, active runs and pinned folders.

Set both usage thresholds to zero to disable them. Set the free space threshold to zero
to disable that check. A run that reaches 10 GiB displays a warning in its steps and
continues running. Adjust the warning or set it to zero separately. Save your settings.
Find the latest report under **GrigDesk storage**.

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
working even if you close the terminal. Check the last cleanup in **GrigDesk storage**
before retrying. Free disk space may take time to update.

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
