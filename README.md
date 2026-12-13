<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en"><img src="docs/assets/readme-hero.svg" width="100%" alt="Crossnode website · Six member cards fan out across the workbench" /></a>
</p>

<p align="center">
  <strong>One desktop workbench for local and remote coding agents.</strong><br />
  <sub>Claude&nbsp;Code · Codex · DeepSeek&nbsp;Harness · Antigravity · MiniMax&nbsp;Code · Grok · ZCode</sub>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><img src="docs/assets/demo-en.svg" width="136" height="42" alt="Try the 42-second interactive demo" /></a>&nbsp;&nbsp;
  <a href="https://github.com/ATtacK030130/CrossNode/releases/latest"><img src="docs/assets/download-en.svg" width="128" height="42" alt="Download the latest Crossnode release" /></a>
</p>

<div align="center">

[**简体中文**](docs/README.zh-CN.md) · [Website](https://attack030130.github.io/CrossNode/?lang=en) · [Quick&nbsp;start](#quick-start) · [Members](https://attack030130.github.io/CrossNode/?lang=en#cards) · [Development](#development-and-validation)

</div>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tour-en-dark.webp" />
    <img src="docs/assets/tour-en-light.webp" width="100%" alt="Pick the Mount Fuji cover, ask Claude for reflections, then switch to moonlight. Open the interactive workbench." />
  </picture></a>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><strong>Open the 42-second tour ↗</strong></a><br />
  <sub>Select the Mount Fuji illustration and ask Claude to animate the boat. The demo runs on sample data without a sign-in or installation.</sub>
</p>

## Build a travel journal together

**Point to the change.** Pick the illustration in the task browser to reference it in chat. While Claude works, press **Alt+Enter** to steer the current task or **Enter** to queue a follow-up.

**Split the work.** Ask Codex to remember the theme and DeepSeek to check the mobile layout. Keep up to four conversations side by side. In Swarm, give each agent a Git worktree, coordinate on the shared board and inspect each set of changes and test results.

**Check the result.** Open a localhost link in the SSH terminal to forward the remote dev server. Review the preview alongside the diff, then [try undoing a change](https://attack030130.github.io/CrossNode/?lang=en#safety) in the browser demo.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/swarm-relay-dark.webp" />
    <img src="docs/assets/swarm-relay-light.webp" width="100%" alt="Swarm overview, handoffs on the board, individual worktrees and the live graph" />
  </picture></a>
</p>

<details>
<summary><strong>Queue, steering and context usage · Desktop recording and shortcuts</strong></summary>

While the agent adds offline reading, you remember a test case. Press **Enter** to queue it. Press **↑** in an empty composer to revise the latest pending message. For a change that affects the current task, press **Alt+Enter** to steer the running turn. If the agent cannot accept the update, Crossnode moves it to the front of the queue.

![Crossnode showing prompt cache hits, a context breakdown, and a queued test request being revised during a reply](docs/assets/v030-queue-en.webp)

<sub>Recorded on Windows in the v0.3.0 workbench. The project, agent replies, and usage readings are examples. The recording shows the actual queue and keyboard interactions.</sub>

| Where | What you can do |
| --- | --- |
| Overview | Type `/context` to inspect the space used by messages, tools, and memory. Compact the conversation here when `/compact` is supported. |
| Status bar | Check context usage on the ring. Expand it for prompt cache hits, output speed, and available quota. |
| Swarm | Send text, images, or files to one member. Right-click a portrait to see its status and retry a failed member independently. |
| Composer | Choose **+ → Add folder** to reference a path in a local project. On Windows desktop you can also drop a folder into the chat. |
| Settings → Preferences | Choose and preview separate fonts for replies, the interface, and code. |

Crossnode prepares eligible sessions when you reopen a conversation. Startup timing separates submission, acceptance, and execution where the agent reports them. Codex profiles now include per-node connection checks. DeepSeek Harness accepts a native profile directory or a provider JSON file.

</details>

## Meet your agents

[Explore all six member cards](https://attack030130.github.io/CrossNode/?lang=en#cards), from Claude’s ginkgo leaves to Grok’s orbit. Scroll through the collection, tilt a card and flip it over. In the workbench, the portraits react as each agent thinks, edits, tests and finishes.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#cards"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/member-cards-dark.webp" />
    <img src="docs/assets/member-cards-light.webp" width="100%" alt="Four cards in the desktop workbench. Open the gallery to explore all six." />
  </picture></a>
</p>

Crossnode supports seven coding agents. Six have collectible cards. Set up each provider’s CLI, account and subscription separately.

<details>
<summary><strong>Compare all seven agent integrations</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/agents-live-dark.webp" />
    <img src="docs/assets/agents-live-light.webp" width="100%" alt="Four agent portraits in different working states" />
  </picture>
</p>

| Agent | Provider Adapter | Highlights |
| :--- | :--- | :--- |
| **Claude Code** | `claude` · Native CLI / SDK | Native permission modes, effort & output controls, session fork & interrupt recovery |
| **Codex** | `codex` · App Server | Reasoning effort tiers, parallel read-only tasks, live quota tracking |
| **DeepSeek Harness** | `dsh` · Harness CLI | Off / Low / High / Max thinking tiers, full MCP & browser workspace recovery |
| **Antigravity** | `antigravity` · ACP Bridge | Model catalog & quota sync, native steering & subagent compatibility |
| **MiniMax Code** | `minimax` · ACP (`mcode`) | Native steering, `/compact`, voiceprint account card, `~/.minimax` Skills/MCP import |
| **Grok** | `grok` · ACP | Model and account discovery, reasoning effort, quota tracking, and compaction |
| **ZCode** | `zcode` · App Server | BigModel and Z.AI Coding Plan, bring your own API key, live model and effort changes |

Choose English, 简体中文 or 繁體中文 for the interface, or import your own character animation packs.

</details>

## Local and SSH workspaces

[Explore execution nodes](https://attack030130.github.io/CrossNode/?lang=en#capabilities). An agent can run on one machine while files and tests stay on another. A shared MCP bridge records commands and changes. When you undo an edit, Crossnode checks the file hash before restoring the previous contents.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#capabilities"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/nodes-topology-dark.svg" />
    <img src="docs/assets/nodes-topology-light.svg" width="100%" alt="The desktop connects through MCP to local and SSH execution nodes" />
  </picture></a>
</p>

<details>
<summary><strong>See the desktop diff, browser and terminal</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.webp" />
    <img src="docs/assets/hero-light.webp" width="100%" alt="Desktop recording of the changes view, task browser and native terminal" />
  </picture>
</p>

Recorded in the desktop workbench with sample data. The terminal uses ConPTY on Windows and a POSIX PTY on macOS. The task browser supports 1×–3× streaming, element picking, ARIA snapshots and `browser_batch`. Enable Skills and MCP servers per project, keep versioned memory across projects or profiles, and search past conversations and Swarm decisions.

</details>

<details>
<summary><strong>Compare the Warm Ivory and Obsidian themes</strong></summary>

<img src="docs/assets/themes-and-tools.webp" width="100%" alt="The same desktop in Warm Ivory and Obsidian" />

| Surface | Light · Warm Ivory | Dark · Obsidian | Semantic Accents |
| :--- | :--- | :--- | :--- |
| Canvas / Paper | `#f0eee6` · `#faf9f5` | `#0a0a0a` · `#111111` | Active / Focus: `#c96442` / `#d97757` (Persimmon) |
| Tonal Panel / Hairline | `#f5f3ec` · `#e2dfd5` | `#171717` · `#232323` | Healthy / Done: `#2f8a57` / `#4bb678` (Moss) |
| Primary / Muted Ink | `#141413` · `#696862` | `#ededed` · `#8c8c88` | Review / Wait: `#7c5cc4` · `#c98a1c` (Plum / Saffron) |

</details>

## Quick Start

| Platform | Installation |
| --- | --- |
| **Windows x64** | Get the installer from [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest). Moving from a source build? Read the [data migration and update guide](docs/APP_UPDATES.md) before the first launch. |
| **macOS 13.5+ preview** | Look for the `arm64.app.zip` (Apple Silicon) or `x64.app.zip` (Intel) archive in [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest). The preview uses an ad-hoc signature and is unnotarized. See the [macOS guide](docs/MACOS.md) for setup and first launch. |

<details>
<summary><strong>Build from source on Windows</strong></summary>

```powershell
git clone https://github.com/ATtacK030130/CrossNode.git
cd CrossNode
npm ci --ignore-scripts
npm run check
npm run build:native
npm run build:remote
npm run build:workbench
npm run build:desktop
.\Start-Crossnode.vbs
```

**Prerequisites**

| Requirement | Used for |
| :--- | :--- |
| **Windows**, Git, **Node.js 24.x** (`>=24 <25`) with npm | Source checkout and application runtime |
| **Rust MSVC toolchain** and Cargo (Rust edition 2024) | Native helpers and Tauri 2 desktop shell |
| **Visual Studio Build Tools** (Desktop C++ & Windows SDK) | Native Windows compilation |
| **Microsoft Edge WebView2 Runtime** & **Microsoft Edge** | Desktop shell, live task browser, and browser tests |
| OpenSSH · optional | SSH-connected execution nodes |
| FFmpeg + FFprobe · optional | Local media processing & custom character animation packs |

**Open the workbench in your browser**

```powershell
npm run workbench
```

`npm run workbench` starts the local workbench on `127.0.0.1` and opens your default browser.

</details>

## Configure Your First Project

1. **Open a project.** Choose a local folder or add an SSH node, verify its host fingerprint and select a remote workspace.
2. **Connect an agent.** Set up the provider’s CLI and account on the machine that will run the agent. Choose a model in Crossnode.
3. **Start a conversation.** Select a permission mode and try “How do I preview this project locally?” Follow the reply, file changes and terminal output in the same window.

<details>
<summary><strong>Agent CLIs, SSH proxy and data storage</strong></summary>

Supported CLI commands include `claude`, `codex`, `dsh`, `agy`, `mcode`, `grok` and `zcode`.

**Optional SSH proxy routing** — Add a `"host:port"` mapping in `.crossnode/ssh-http-proxies.json` (for example `{"203.0.113.20:22":"http://127.0.0.1:8080"}`). Unlisted destinations connect directly. Mapped destinations retain the original host fingerprint and always use the configured proxy.

- **Local application data** lives under `%LOCALAPPDATA%/CrossnodeWorkstation/` on Windows and `~/Library/Application Support/CrossnodeWorkstation/` on macOS. Windows installations use `installed/stable/`, while source checkouts use `workbenches/<key>/`. Back up this data separately from your Git repository.
- **Commands** run with your OS account’s privileges. Permission settings and project path checks do not provide an OS sandbox.
- **Model providers** may receive file contents, tool output and messages. Review each provider's terms and data policies before connecting private projects.

</details>

## Development and Validation

```powershell
npm run check
npm test
```

<details>
<summary><strong>Build scripts, repository map and source packaging</strong></summary>

### Key Commands

| Command | Purpose |
| :--- | :--- |
| `npm run build:native` | Platform-native execution, file-picker, and ConPTY/POSIX terminal helpers |
| `npm run build:remote` | MCP bridge and remote agent runners (`dist/remote/*.mjs`) |
| `npm run build:workbench` | React frontend (`dist/workbench/`) |
| `npm run build:desktop` | Desktop host (`dist/native/workbench-host.mjs`) and Tauri 2 shell |
| `npm run doctor` | Check local runtime and CLI tool availability |
| `npm run smoke:desktop` | Isolated native desktop smoke check on Windows or macOS |
| `npm run build:macos` | Experimental ad-hoc signed Mac `.app.zip` for the current architecture |
| `npm run contracts` | Regenerate tool and API contract schemas |

> For frontend edits, rebuild `build:workbench`. For backend/host edits, rebuild `build:desktop` (plus `build:native` / `build:remote` as needed) before restarting.

### Repository Map

```text
packages/contracts/     Tool and API contracts
packages/p0-host/       Local file/command execution and SQLite operation ledger
packages/coordinator/   Projects, SSH nodes, profiles, conversations, memory, and browsers
packages/swarm/         Multi-agent Swarm board, worktree dispatch, and evidence tools
packages/squads/        Persistent Squads and supervisor workflows
packages/extensions/    Scoped Skills and third-party MCP servers
packages/mcp-bridge/    MCP-to-host bridge
packages/agent-host/    Agent runners and provider protocols
packages/workbench/     React 19 desktop frontend
native/                 Rust native helpers and Tauri 2 desktop shell
scripts/                Build, packaging, and acceptance utilities
tests/                  Unit, integration, and real-browser tests
```

### Source packaging and advanced CLI

Use `npm run package:source -- --output <new-directory>` (add `--zip` on Windows) to export an allowlisted, secret-scanned source copy with a `SHA-256` manifest.

The advanced `frontend:connect` CLI requires explicit SSH targets (`--host`, `--user`, `--remote-root`, `--remote-claude`). Pass `--plan` to inspect without connecting.

</details>

---

## License

The [MIT License](LICENSE) covers Crossnode’s source code, original character illustrations, state animations and collectible card artwork.

For third-party licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Product and company names identify integrations and do not imply endorsement.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en"><img src="docs/assets/logo.svg" width="36" height="36" alt="Crossnode" /></a><br />
  <a href="https://attack030130.github.io/CrossNode/?lang=en">Website</a> · <a href="https://attack030130.github.io/CrossNode/?lang=en#faq">FAQ</a> · <a href="https://github.com/ATtacK030130/CrossNode/releases/latest">Latest release</a>
</p>
