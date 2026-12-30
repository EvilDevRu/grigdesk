# Connect MiniMax Code

MiniMax Code is a standalone command-line agent (`mcode`). GrigDesk talks to it over the
ACP protocol: each message starts an `mcode acp` process, and the conversation is stored
by the agent itself and continued by its session identifier.

## Installation and sign-in

Install `mcode` on the computer running the **GrigDesk server**. Chat only needs the CLI
and a signed-in account. Docker is required for pipeline stages on macOS and Windows.

1. Open **Settings → Executors → MiniMax Code**.
2. On Linux, click **Install**. Wait for the [installation plan](settings.md#update-an-agent-in-grigdesk-qt),
   check the version and confirm the installation. Checking dependencies may take several minutes.
   Automatic setup requires Bash, npm, Node.js with headers,
   and access to the npm registry and `npmmirror.com`. GrigDesk checks SQLite with
   an in-memory database. If npm or Node.js is unavailable, click **Open in terminal**
   and run the official installer command shown.
3. On macOS and Windows, install a current release of Node.js 24 with npm and run
   the command on the card in a terminal on the server. On macOS, use
   `npm install -g @minimax-ai/code@0.9.3 --include=optional "--allow-scripts=@minimax-ai/code,better-sqlite3"`.
   In PowerShell, use `npm.cmd` in place of `npm`. Restart the server after changing PATH.
4. Run `mcode login --region global` or `mcode.cmd login --region global` in PowerShell.
   For an account in mainland China, use `--region cn`. Open the link printed in the
   terminal and confirm the code.
5. Refresh the card. It should show “Host CLI (mcode login)”. Refresh the card again
   after signing out to see the current status.

For a custom installation, set `GRIGDESK_MINIMAX_BIN` on the server. Provide the
absolute path to `mcode` on macOS or to `node_modules\@minimax-ai\code\cli.js` under
the global npm directory on Windows. The server needs `node.exe` on its PATH.

If you set `GRIGDESK_MINIMAX_HOME` on the server, select the same folder before signing in
with `export MINIMAX_DATA_DIR='/path/to/folder'` or `$env:MINIMAX_DATA_DIR = 'C:\MiniMax'`
in PowerShell. Keep the profile on a local disk that supports hard links. If SQLite is busy,
close other `mcode` sessions and check that the data folder is accessible.

## Pipeline stages

MiniMax Code can be the primary or fallback [pipeline](pipelines.md) executor.
Use a global npm installation of `mcode` 0.8.8, 0.9.2, or 0.9.3 and sign in to a subscription account.

- Linux uses `/usr/bin/bwrap` (bubblewrap) by default.
- On macOS and Windows, start Docker Desktop in Linux container mode. Allow Docker to
  access the server, project, stage state, CLI, and MiniMax profile directories.
  On Windows, keep stage state on a local NTFS volume. If your pipeline profile
  includes Bash scripts, install Git for Windows.
  Build the image once on the server using the `server/build/minimax` folder from
  your GrigDesk installation. On Windows, look under the installed application's
  `server` directory. On macOS, look in the server resources. In the directory
  containing the `Dockerfile`, run `docker build -t grigdesk-minimax:1 .`
  The build requires internet access.

GrigDesk checks sign-in, version, and isolation before contacting the model.
If Docker or the local image is missing, GrigDesk reports the problem. It never pulls
the image automatically or runs commands without isolation. In Docker, commands use
Bash and Linux paths. The project is mounted at `/workspace` and artifacts at `/state`.
The stage browser requires a Linux server.

Open the node and choose **Executors → MiniMax Code**. The default model is MiniMax-M4.
M4 and M3.1-Flash offer five effort levels from `low` to `max`. Leave M3 at Unset.
Your subscription determines which listed models you can use. If the stage is running,
saved settings apply on the next launch of that node.

Each stage starts a fresh session. Commands run in a separate sandbox without network
access. Only stages with write access can change project files. Browser tools require
permission from the node. Requests for user input are denied automatically. If the
connection drops after submission begins, check the journal and files before retrying.
GrigDesk will not automatically repeat that work with a fallback executor.

## Chat turns, permissions, and clarifications

- In chat, MiniMax runs directly on your computer without a sandbox. **Ask** shows the requests
  MiniMax sends to GrigDesk. MiniMax may edit project and temporary files without
  asking. Choose **Plan** to review the plan first.
- **Auto** approves requests to read, search and think. You review requests to edit or
  move files and run commands. GrigDesk work tools keep their own approval rules.
- **No confirmations** requires direct SSH to be allowed and the database plugin to be off.
- If **Plan** is unavailable, you can switch modes and resend the message without
  resetting chat memory.
- When MiniMax asks to run a command, GrigDesk checks direct SSH and remote database
  restrictions before showing the request. With a restriction active it also blocks
  commands it cannot parse. This check can only stop a command in advance when
  MiniMax requests permission.
- Before approving a replacement, check the file path and the **was** and **now**
  columns. Approval applies to a single call. If MiniMax offers only a permanent
  permission, GrigDesk cancels the request.
- If MiniMax reports that a restricted command ran successfully without asking,
  the activity feed shows a warning. A denied request shows only the blocking notice.
- **Stop** ends the turn even if the agent ignores cancellation. The activity feed keeps
  the steps collected so far. The next message continues the same conversation.
- If GrigDesk cannot confirm the MiniMax subscription provider, it stops before
  sending your message. Check your sign-in and active mcode profile. If the requested
  model is unavailable, the chat may use another known model on the same subscription.
- The history marks the model as requested until MiniMax reports the actual model.
  If the service switches models, the history shows the model reported in the reply.
  At the end of a turn the counter shows the output token count when available.
  The “≈” symbol indicates incomplete data.
- A clarification sent after the agent’s first action is delivered at once and marked as
  forwarded. Its answer arrives as part of the message text.
- GrigDesk work tools — SSH, databases, browser, and help — are available to the agent
  through the built-in GrigDesk bridge.

## Limitations

- Subscription quotas are not shown in the header yet: the source is unverified.
- If the agent could not restore the conversation (for example, after its data folder
  changed), reset the agent memory in the chat — a new session starts.
- GrigDesk system instructions and images in messages are not passed to the agent.
