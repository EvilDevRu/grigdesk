<p align="center">
  <a href="https://grigdesk.com">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/images/readme/hero-mobile.svg">
      <img src="docs/images/readme/hero.svg" width="1280" alt="GrigDesk — Your agents. One workspace. Plan, build, review, test.">
    </picture>
  </a>
</p>

**GrigDesk 0.3** is an open-source workspace for AI coding agents.
Run agents on your own Linux, Windows, or macOS computer.
[Connect from Android or another computer](docs/grigdesk/guide/en/connections.md)
to follow tasks and review changes.

[**Install**](#install) · [English guide](docs/grigdesk/guide/en/README.md) ·
[На русском](docs/grigdesk/guide/ru/README.md)

## Working with agents

- **[Chat](docs/grigdesk/guide/en/chats.md).** Ask an agent to trace a bug, fix it, and run the
  relevant tests. [Review the diff](docs/grigdesk/guide/en/code.md) in GrigDesk.
- **[Pipelines](docs/grigdesk/guide/en/pipelines.md).** Set up a reusable [route](docs/grigdesk/guide/en/routes.md)
  for planning, implementation, and review. Assign agents to stages, add tests, and choose where to
  [pause for approval](docs/grigdesk/guide/en/gates.md).
- **Agent ensembles (in development).** You set a goal. A coordinator will split the work
  among agents and adjust their assignments as they investigate in parallel.
  A separate agent will review the findings or patch before you give final approval.

<p align="center">
  <picture>
    <source media="(max-width: 640px)" srcset="docs/images/readme/pipeline-mobile.png">
    <img src="docs/images/readme/pipeline.png" width="1440" alt="The pipeline has passed tests and code review and is waiting for approval before publishing.">
  </picture>
</p>

*A pipeline awaiting approval in the [Qt client](docs/grigdesk/guide/en/installation.md#grigdesk-qt-client),
built separately for Linux and Android.*

## Install

The full release targets the platforms below. Check the
[latest release](https://github.com/EvilDevRu/grigdesk/releases/latest) for available downloads.

- **[Linux](docs/grigdesk/guide/en/installation.md#linux)** — Choose the x64 or ARM64 offline ZIP.
  The [installer](https://github.com/EvilDevRu/grigdesk/releases/latest/download/grigdesk-install)
  and Debian/Ubuntu `.deb` are x64 only.
- **[Windows](docs/grigdesk/guide/en/installation.md#windows)** — Extract the x64 or ARM64 ZIP
  and run `.\grigdesk-install.ps1` in PowerShell.
- **[macOS](docs/grigdesk/guide/en/installation.md#macos)** — On Apple silicon with macOS 15 or later,
  extract the ARM64 ZIP and run the installer in Terminal.
- **[Android](docs/grigdesk/guide/en/installation.md#android)** — Use the ARM64 APK for Android 11+
  phones and tablets, or the `x86_64` APK for an emulator.

## Start a project chat

Choose Claude Code, OpenAI Codex, Kimi Code, DeepSeek, GLM, Qwen, or MiniMax Code.

1. Open GrigDesk and select the machine with your code. In **Settings → AI providers**, set up one agent
   with your own account or API key.
2. In [Projects](docs/grigdesk/guide/en/projects.md), create a project, add an existing repository,
   and save. Select **Chat with the project**.
3. Choose a model and check the working folder and permissions. Try asking
   “Which command runs the unit tests? Show me where it’s defined without running it.”

You can chat without a task tracker. The [task board](docs/grigdesk/guide/en/tasks.md)
uses drivers for external trackers such as [Bitrix24](https://github.com/EvilDevRu/grigdesk-b24) and
[Jira Cloud](https://github.com/EvilDevRu/grigdesk-jira).

## Documentation

Press **F1** in the desktop app for the guide that matches your server version.

- [Getting started](docs/grigdesk/guide/en/getting-started.md) ·
  [Troubleshooting](docs/grigdesk/guide/en/troubleshooting.md)
- [DeepSeek and GLM](docs/grigdesk/guide/en/deepseek.md) · [Qwen](docs/grigdesk/guide/en/qwen.md) ·
  [MiniMax Code](docs/grigdesk/guide/en/minimax.md)
- [Plugins](docs/grigdesk/guide/en/plugins.md) · [Plugin API](docs/grigdesk/plugins/author-contract.md) ·
  [Example plugin](packages/plugin-types/example/README.md)
- [Developer docs](docs/README.md) · [Contributing](CONTRIBUTING.md) ·
  [Issues](https://github.com/EvilDevRu/grigdesk/issues)

[MIT license](LICENSE) © Dmitry Yurchenko.
