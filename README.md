<h1 align="center">Crossnode</h1>

<p align="center">
  <strong>Two machines, one project.</strong><br />
  Where an agent runs no longer decides where your code lives.<br />
  <sub>Claude&nbsp;Code · Codex · DeepSeek&nbsp;Harness · Antigravity · MiniMax&nbsp;Code · Grok · ZCode · Pi</sub>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><img src="docs/assets/demo-en.svg" width="118" height="42" alt="Try the 42-second interactive demo" /></a>&nbsp;
  <a href="https://github.com/ATtacK030130/CrossNode/releases/latest"><img src="docs/assets/download-en.svg" width="108" height="42" alt="Download the latest Crossnode release" /></a>
</p>

<div align="center">

[**简体中文**](docs/README.zh-CN.md) · [Interactive Website](https://attack030130.github.io/CrossNode/?lang=en) · [Cross-Node Topologies](#three-ways-to-work-across-nodes) · [Member Cards](#member-cards-and-agent-integrations) · [Plugins](#plugins) · [Quick Start](#quick-start)

</div>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-en-dark.webp" />
    <img src="docs/assets/hero-en-light.webp" width="100%" alt="Crossnode hero: six 3D agent member cards across win-local (Windows) and linux-us (Ubuntu SSH) converging on one shared execution workspace via MCP." />
  </picture></a><br />
  <sub>Persimmon = local node (<code>win-local</code>) · Plum = remote SSH node (<code>linux-us</code>) · Both edit the same project workspace over MCP.</sub>
</p>

## One workbench across local and SSH nodes

Most multi-agent tools keep every agent on one machine. Crossnode decouples **where an agent runs** from **where the project files and tools execute** — run Claude Code on a remote Linux server alongside Codex or Antigravity on your Windows desktop, working on the exact same repository in one window.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tour-en-dark.webp" />
    <img src="docs/assets/tour-en-light.webp" width="100%" alt="Interactive Crossnode workbench showing the live cross-node MCP route bar between Claude on linux-us and Codex on win-local, with the Mount Fuji task browser preview." />
  </picture></a><br />
  <sub><a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><strong>Open the live 42-second interactive demo ↗</strong></a> · Click the project chip in the route bar to flip the execution workspace between <code>win-local</code> and <code>linux-us</code>.</sub>
</p>

<details>
<summary><strong>Split view &amp; multi-node Swarm collaboration</strong></summary>

Compare agents side by side in [split view](https://attack030130.github.io/CrossNode/?lang=en&scene=split#tour) (up to four panes on desktop), or coordinate heterogeneous agents across local and remote nodes on the [Swarm board](https://attack030130.github.io/CrossNode/?lang=en&scene=swarm#tour) with shared folders or isolated Git worktrees. The board also shows the subagents each member starts.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en&amp;scene=split#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/split-en-dark.webp" />
    <img src="docs/assets/split-en-light.webp" width="100%" alt="Split view with Claude running on linux-us and Codex running on win-local side by side, sharing the same field-notes workspace." />
  </picture></a>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en&amp;scene=swarm#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/swarm-en-dark.webp" />
    <img src="docs/assets/swarm-en-light.webp" width="100%" alt="Cross-node Swarm board showing agents across win-local and linux-us working in isolated Git worktrees with verified test receipts." />
  </picture></a>
</p>

| What you want to do | How to do it |
| --- | --- |
| Add a request while an agent is running | Press **Enter** to send text, images, audio, PDFs, videos or files. They join the running turn where the agent supports it, and otherwise queue until the turn ends. |
| Change or hurry queued messages | In an empty composer, press **↑** to take them back for editing or **Ctrl+Enter** to send them all now. **Esc** interrupts the reply and sends them. |
| Inspect live context &amp; quota | Open the status ring for cache hits, output speed and quota, or type `/context` for a breakdown. |
| Reference a folder or browser element | Pick elements directly in the task browser, or use **+ → Add folder** (or drag a folder on Windows). |

</details>

## Three ways to work across nodes

Connect an SSH host in **Settings → Nodes**, verify the host fingerprint and approve the setup plan — Crossnode deploys or reuses its remote component (CNS) automatically with no manual install scripts.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#capabilities"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/topology-en-dark.webp" />
    <img src="docs/assets/topology-en-light.webp" width="100%" alt="Crossnode cross-node topologies: Local Agent to Remote Project, Remote Agent to Local Project, and Cross-Node Swarm over MCP and SSH." />
  </picture></a>
</p>

| Topology | Where agents run | Where files &amp; commands execute | Best for |
| :--- | :--- | :--- | :--- |
| **Local → Remote** | Your desktop (`win-local`) | Remote SSH server (`linux-us`) | Keep Linux toolchains, Docker, GPUs and dev servers on the server; auto-forward ports to your local task browser |
| **Remote → Local** | Remote SSH server (`linux-us`) | Your desktop (`win-local`) | Use a CLI/account signed in on a remote server to edit your local project over Crossnode MCP |
| **Cross-Node Swarm** | Mixed local + multiple SSH hosts | Shared workspace or isolated Git worktrees | Pair heterogeneous agents across machines on one codebase with a shared board and merge review |

<details>
<summary><strong>SSH terminal &amp; automatic port forwarding to the local task browser</strong></summary>

[Open the SSH terminal demo](https://attack030130.github.io/CrossNode/?lang=en&scene=ssh#tour) and click `http://localhost:5173/` in the remote output. Crossnode forwards the remote port automatically and renders the live preview inside your local task browser (`linux-us:5173 → local task browser`).

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en&amp;scene=ssh#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tunnel-en-dark.webp" />
    <img src="docs/assets/tunnel-en-light.webp" width="100%" alt="Task browser showing the live Mount Fuji preview forwarded from linux-us:5173 over SSH." />
  </picture></a>
</p>

</details>

## Review every line, undo with one click

Every file edit is tracked by operation ID and verified by file hash before restore — so undoing an agent’s change never overwrites manual edits you made afterwards. [Try the interactive diff &amp; rollback demo ↗](https://attack030130.github.io/CrossNode/?lang=en#safety)

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#safety"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/undo-en-dark.webp" />
    <img src="docs/assets/undo-en-light.webp" width="100%" alt="Review the diff in src/useSunset.ts before applying changes_apply, with hash-verified changes_restore for one-click undo." />
  </picture></a>
</p>

## Member cards and agent integrations

Pick any card below to flip it in the [interactive 3D collection](https://attack030130.github.io/CrossNode/?lang=en#cards) — portraits react live to task progress, and custom animation packs are supported.

> **Note:** Six members currently ship with original animated character states and collectible 3D cards; **ZCode** and **Pi** character states are not finished yet and currently display their native brand marks.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-claude"><img width="32%" src="docs/assets/card-claude.webp" alt="Claude · Ginkgo" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-codex"><img width="32%" src="docs/assets/card-codex.webp" alt="Codex · Celestial" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-deepseek"><img width="32%" src="docs/assets/card-deepseek.webp" alt="DeepSeek · Sonar" /></a><br />
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-antigravity"><img width="32%" src="docs/assets/card-antigravity.webp" alt="Antigravity · Elements" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-minimax"><img width="32%" src="docs/assets/card-minimax.webp" alt="MiniMax · Waveform" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-grok"><img width="32%" src="docs/assets/card-grok.webp" alt="Grok · Orbit" /></a>
</p>

<details>
<summary><strong>Compare all eight agent integrations</strong></summary>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#cards"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/members-dark.webp" />
    <img src="docs/assets/members-light.webp" width="100%" alt="Six animated member portraits with the ZCode and Pi brand marks." />
  </picture></a>
</p>

| Agent | Provider Adapter | Character Card | Highlights |
| :--- | :--- | :---: | :--- |
| **Claude Code** | `claude` · Native CLI / SDK | Animated card | Native permission modes, effort &amp; output controls, session fork &amp; interrupt recovery |
| **Codex** | `codex` · App Server | Animated card | Reasoning effort tiers, parallel read-only tasks, live quota tracking |
| **DeepSeek Harness** | `dsh` · Harness CLI | Animated card | Off / Low / High / Max thinking tiers, full MCP &amp; browser workspace recovery |
| **Antigravity** | `antigravity` · ACP Bridge | Animated card | Model catalog &amp; quota sync, native multimodal steering (`image` / `audio` / `embeddedContext`) &amp; subagent compatibility |
| **MiniMax Code** | `minimax` · ACP (`mcode`) | Animated card | Native steering, `/compact`, voiceprint account card, `~/.minimax` Skills/MCP import |
| **Grok** | `grok` · ACP | Animated card | Model and account discovery, reasoning effort, quota tracking, and compaction |
| **ZCode** | `zcode` · App Server | Native mark *(WIP)* | BigModel and Z.AI Coding Plan, bring your own API key, live model and effort changes |
| **Pi** | `pi` · Native CLI | Native mark *(WIP)* | Native session runner, model catalog discovery, context &amp; dashboard integration |

</details>

<details>
<summary><strong>Workbench preferences, memory and tools</strong></summary>

- **Appearance** includes Warm Ivory and Obsidian themes, with English, 简体中文 and 繁體中文 interfaces. Preview separate fonts for replies, UI and code under **Settings → Preferences**.
- **Memory** keeps revisions at the project, profile and global levels. Search your conversation history and Swarm decisions.
- **Tools** include project-specific Skills and MCP servers. The task browser supports element picking, ARIA snapshots and batched actions. The terminal uses ConPTY on Windows and a POSIX PTY on macOS and Linux.
- **Files** open beside the chat. PDF, DOCX, SVG, image, audio and video files preview right in the sidebar.

</details>

## Plugins

Add what Crossnode is missing: whole pages, conversation panels, composer buttons, `/` commands, styles, or a background task that reacts when a turn finishes. A plugin is a folder with a `plugin.json` and a little JavaScript. Install one under **Settings → Plugins** from a Git URL, a GitHub `owner/repo` or a local folder, and reload it there as you edit. [See a small example ↗](https://attack030130.github.io/CrossNode/?lang=en#plugins) or read the [plugin guide](docs/PLUGINS.md) (in Chinese).

> **Note:** Plugins are not sandboxed and have the same access as Crossnode itself. Only install ones you trust.

## Quick Start

| Platform | Installation |
| --- | --- |
| **Windows x64** | Get the installer from [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest). Moving from a source build? Read the [data migration and update guide](docs/APP_UPDATES.md) before the first launch. |
| **macOS 13.5+ preview** | Look for the `arm64.app.zip` (Apple Silicon) or `x64.app.zip` (Intel) archive in [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest). The preview uses an ad-hoc signature and is unnotarized. See the [macOS guide](docs/MACOS.md) for setup and first launch. |
| **Linux preview** | Build from source on Arch Linux or Debian/Ubuntu with the [Linux guide](docs/LINUX.md). There are no prebuilt packages yet. |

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
| **Visual Studio Build Tools** (Desktop C++ &amp; Windows SDK) | Native Windows compilation |
| **Microsoft Edge WebView2 Runtime** &amp; **Microsoft Edge** | Desktop shell, live task browser, and browser tests |
| OpenSSH · optional | SSH-connected execution nodes |
| FFmpeg + FFprobe · optional | Local media processing &amp; custom character animation packs |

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

Supported CLI commands include `claude`, `codex`, `dsh`, `agy`, `mcode`, `grok`, `zcode` and `pi`.

**Optional SSH proxy routing** — Add a `"host:port"` mapping in `.crossnode/ssh-http-proxies.json` (for example `{"203.0.113.20:22":"http://127.0.0.1:8080"}`). Unlisted destinations connect directly. Mapped destinations retain the original host fingerprint and always use the configured proxy.

- **Local application data** lives under `%LOCALAPPDATA%/CrossnodeWorkstation/` on Windows and `~/Library/Application Support/CrossnodeWorkstation/` on macOS. Windows installations use `installed/stable/`, while source checkouts use `workbenches/<key>/`. Back up this data separately from your Git repository.
- **Commands** support per-project OS command sandbox modes (`host_contained`, `workspace_sandbox`, `strict_offline`), with an explicit project setting taking precedence. By default, `ask`/`auto` uses `workspace_sandbox` on Linux/macOS and `host_contained` on Windows, while `full_access` (including full-access Swarm workers) defaults to `host_contained`. `host_contained` manages the process tree and drops excess OS privileges without file or network isolation—commands can write anywhere your account can, whereas file tools (`changes_apply`) still ask before editing outside the workspace in `ask`/`auto` modes.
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
