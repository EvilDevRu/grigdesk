# Connect MiniMax Code

MiniMax Code is a standalone command-line agent (`mcode`). GrigDesk talks to it over the
ACP protocol: each message starts an `mcode acp` process, and the conversation is stored
by the agent itself and continued by its session identifier.

## Installation and sign-in

1. Open **Settings → Executors → MiniMax Code**.
2. Click **Install**: GrigDesk installs the `@minimax-ai/code` npm package and finds the
   `mcode` command. You need Node.js with headers and access to the npm registry and
   `npmmirror.com` (the agent’s ready-made database module comes from there). If setup
   reports that npm or Node.js is unavailable, click **Open in terminal** in the
   installation dialog or on the card and run the official installer command shown.
3. Sign in from a terminal with `mcode login --region global`. For a mainland China
   account pass `--region cn`: open the link from the terminal and confirm the code.
4. Refresh the card: the state changes to “Host CLI (mcode login)”.

During installation GrigDesk checks SQLite with an in-memory database. If the check
fails, reinstall the CLI and check that npm allows the installation scripts for
`@minimax-ai/code` and `better-sqlite3`.

Refresh the card again after signing out of MiniMax Code. If there are no active
profiles, the card will prompt you to sign in.

If you set a different agent data folder (the `GRIGDESK_MINIMAX_HOME` variable), run the
sign-in command with the same folder: prefix it with `MINIMAX_DATA_DIR=<folder>`.

## Turns, permissions, and clarifications

- MiniMax runs directly on your computer without a sandbox. **Ask** shows the requests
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
