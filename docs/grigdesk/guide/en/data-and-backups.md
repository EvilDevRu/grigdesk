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

GrigDesk removes run directories in a daily pass once 14 days have elapsed since the turn ended.
To keep a run, create an empty `.keep` file in its directory or ask the agent to pin the run.
Placement follows the executor's write permissions. Turns that cannot use a run directory
continue to use the previous layout.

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
