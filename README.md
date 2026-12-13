<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en"><img src="docs/assets/readme-hero.svg" width="100%" alt="Crossnode website · Six member cards fan out across the workbench" /></a>
</p>

<p align="center">
  <strong>One workbench for local and remote coding agents.</strong><br />
  <sub>Claude&nbsp;Code · Codex · DeepSeek&nbsp;Harness · Antigravity · MiniMax&nbsp;Code · Grok · ZCode</sub>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><img src="docs/assets/demo-en.svg" width="118" height="42" alt="Try the 42-second interactive demo" /></a>&nbsp;
  <a href="https://github.com/ATtacK030130/CrossNode/releases/latest"><img src="docs/assets/download-en.svg" width="108" height="42" alt="Download the latest Crossnode release" /></a>
</p>

<div align="center">

[**简体中文**](docs/README.zh-CN.md) · [Website](https://attack030130.github.io/CrossNode/?lang=en) · [Install](#quick-start) · [Cards](https://attack030130.github.io/CrossNode/?lang=en#cards)

</div>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tour-en-dark.webp" />
    <img src="docs/assets/tour-en-light.webp" width="100%" alt="Pick the Mount Fuji cover, ask Claude for reflections, then switch to moonlight. Open the interactive workbench." />
  </picture></a>
</p>

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#tour"><strong>Open the 42-second tour ↗</strong></a><br />
  <sub>Explore a sample project in your browser. No installation or sign-in needed.</sub>
</p>

## Build a travel journal together

Pick Mount Fuji in the task browser to add the illustration to your message. Ask Claude to animate the boat. In the next pane, ask Codex to save the reader’s choice of light or dark mode.

[Open the Swarm board](https://attack030130.github.io/CrossNode/?lang=en&scene=swarm#tour) and select a teammate to see their branch and test results. Codex works on themes in `wt/sunset`. DeepSeek checks narrow screens in `wt/layout`. Once all 21 checks pass, Claude hands both branches back for review.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en&amp;scene=swarm#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/swarm-en-dark.webp" />
    <img src="docs/assets/swarm-en-light.webp" width="100%" alt="Codex reports 12 theme tests, DeepSeek finishes 9 layout checks, and Claude summarizes both branches." />
  </picture></a>
</p>

<details>
<summary><strong>Split view, context usage and queued messages</strong></summary>

[Open the split view](https://attack030130.github.io/CrossNode/?lang=en&scene=split#tour) to compare Claude’s cover changes with Codex’s theme tests. The desktop can show up to four conversations side by side.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en&amp;scene=split#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/split-en-dark.webp" />
    <img src="docs/assets/split-en-light.webp" width="100%" alt="Claude illustrates the cover while Codex saves the theme preference. The usage panel shows context, cache hits and output speed." />
  </picture></a>
</p>

| What you want to do | How to do it |
| --- | --- |
| Add a night mode test after the cover is done | Press **Enter** to queue the request. Press **↑** in an empty composer to edit the last pending message. |
| Add reflections while Claude is still drawing | Press **Alt+Enter** to steer the current turn. If the agent can’t take it yet, the request goes to the front of the queue. |
| See how much context is left | The status ring shows how much is in use. Open it for cache hits, output speed and available quota. Type `/context` for the breakdown by messages, tools and memory. |
| Reference a folder | Use **+ → Add folder** in the composer. On the Windows desktop you can also drag a folder into chat. |

</details>

## Meet your agents

Pick a card to open it in the [collection](https://attack030130.github.io/CrossNode/?lang=en#cards). Scroll to change members, click to turn a card over or open the full-screen view and use **←** and **→**.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-claude"><img width="32%" src="docs/assets/card-claude.webp" alt="Claude · Ginkgo" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-codex"><img width="32%" src="docs/assets/card-codex.webp" alt="Codex · Celestial" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-deepseek"><img width="32%" src="docs/assets/card-deepseek.webp" alt="DeepSeek · Sonar" /></a><br />
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-antigravity"><img width="32%" src="docs/assets/card-antigravity.webp" alt="Antigravity · Elements" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-minimax"><img width="32%" src="docs/assets/card-minimax.webp" alt="MiniMax · Waveform" /></a>
  <a href="https://attack030130.github.io/CrossNode/?lang=en#card-grok"><img width="32%" src="docs/assets/card-grok.webp" alt="Grok · Orbit" /></a>
</p>

Try [Antigravity’s card](https://attack030130.github.io/CrossNode/?lang=en#card-antigravity). Switch from neon to carbon and watch the number and badge change. Flip the card to see where the element sits in the periodic table.

<details>
<summary><strong>Compare all seven agent integrations</strong></summary>

Six agents have collectible cards. ZCode uses its logo. The portraits react to task progress. You can also import custom animations. Configure each provider’s CLI and account separately.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#cards"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/members-dark.webp" />
    <img src="docs/assets/members-light.webp" width="100%" alt="Six animated portraits switch from typing to celebrating. ZCode appears with its logo." />
  </picture></a>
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

</details>

## Run remotely, preview locally

[Open the SSH terminal demo](https://attack030130.github.io/CrossNode/?lang=en&scene=ssh#tour) and click `http://localhost:5173/` in the output. Crossnode forwards the remote port and opens the journal in the task browser. Your files, dependencies and dev server can stay on the remote machine.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en&amp;scene=ssh#tour"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tunnel-en-dark.webp" />
    <img src="docs/assets/tunnel-en-light.webp" width="100%" alt="Follow the development server link from the SSH terminal into the forwarded Mount Fuji preview." />
  </picture></a>
</p>

A local agent can work on a remote project over MCP. In Swarm, share a folder or give each member a separate Git worktree. [Compare local, SSH and Swarm setups](https://attack030130.github.io/CrossNode/?lang=en#compare).

## Change the sunset time, then undo it

[Try a one-line edit](https://attack030130.github.io/CrossNode/?lang=en#safety) that switches the journal to night mode at 18:00. Review the diff, apply the change and undo it. The demo changes only the example on the page.

In the desktop app, you can trace a change by its operation ID. Crossnode checks the file hash before restoring an edit to protect any work you’ve done since.

<p align="center">
  <a href="https://attack030130.github.io/CrossNode/?lang=en#safety"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/undo-en-dark.webp" />
    <img src="docs/assets/undo-en-light.webp" width="100%" alt="Apply the change in src/useSunset.ts to see moonlight. Undo it to bring back the sunset." />
  </picture></a>
</p>

<details>
<summary><strong>Workbench preferences, memory and tools</strong></summary>

- **Appearance** includes Warm Ivory and Obsidian themes, with English, 简体中文 and 繁體中文 interfaces. Preview separate fonts for replies, UI and code under **Settings → Preferences**.
- **Memory** keeps revisions at the project, profile and global levels. Search your conversation history and Swarm decisions.
- **Tools** include project-specific Skills and MCP servers. The task browser supports element picking, ARIA snapshots and batched actions. The terminal uses ConPTY on Windows and a POSIX PTY on macOS.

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
