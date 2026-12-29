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

Each chat is a separate file `chats/YYYY-MM/<id>.json`, where `YYYY-MM` is the chat's creation month.
To find a chat by the ID in the interface address, look for `<id>.json` in the month folders.
Defaults for new chats live in `meta.json` and deletion records in `deleted.json`.
Reading conversations is only allowed with explicit human permission.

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

## Cleaning old artifacts

1. Back up artifacts you need. Cleanup is irreversible and does not check conversation links;
   images in old replies may disappear when their files are removed.
2. Run `grigdesk-ctl artifacts-cleanup --dry-run`. Check the root, each directory, sizes and total.
   `GRIGDESK_ARTIFACTS_DIR` selects another root. A large scan may take minutes. The terminal shows
   the phase and elapsed time. During verification, the bar shows progress through the entries
   and the current directory. Ctrl+C cancels the preview in both the command and the menu.
3. Run `grigdesk-ctl artifacts-cleanup` when the list is correct. Set age with `--older-than 12h`
   or `--older-than 14d`; whole minutes `m`, hours `h` and days `d` are supported, with a default of 7 days.
   `--keep-generations 3` sets how many recent test-cache generations to keep; `--json` outputs a script report.
4. Alternatively, choose Developer → Artifacts cleanup in the terminal menu. Cancel is highlighted below
   the report. Scroll with PgUp/PgDn or Home/End. Use the arrow keys to select Delete and press Enter.
   The menu rechecks the listed candidates and skips directories with errors. Esc cancels cleanup.
5. Check the report. Young or busy directories and core Node cache content are preserved.
   Cleanup does not block executor startup when it finds only young data.
   New directory-lock operations wait while removal runs; another cleanup skips directories if its barrier is busy.
   You can rerun after completion. Reported bytes estimate removed files and may differ from free-space gains.
   On error, resolve the reason and retry; other directories may already have been removed.
   Ctrl+C exits with 130 and SIGTERM with 143. Removing the current directory may finish, but later ones are kept.
   The partial report remains; JSON records cancellation as `interrupted: true`.

Old topics are cleaned manually. DeepSeek tests remove only their known old outputs.
Restore lost user files from backups; regenerate test builds through normal preparation.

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
