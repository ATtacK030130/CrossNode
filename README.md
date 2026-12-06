<p align="center">
  <img src="docs/assets/readme-hero.svg" alt="Crossnode — Your agents. Your projects. One workbench." width="100%">
</p>

<p align="center">
  <strong>A Windows workbench for AI agents and the projects they work on.</strong><br>
  Conversations, tools, terminals, and browser previews — connected in one place.
</p>

<p align="center">
  <a href="https://github.com/ATtacK030130/CrossNode/releases/latest">Windows installer</a> ·
  <a href="#build-on-windows">Build from source</a> ·
  <a href="docs/MACOS.md">macOS preview</a> ·
  <a href="#inside-the-workbench">Explore</a> ·
  <a href="#configure-your-first-project">First project</a> ·
  <a href="#development-and-validation">Develop</a> ·
  <a href="#license">MIT license</a>
</p>

---

Crossnode connects local and SSH-connected coding agents to a local execution host through an MCP bridge. Keep the conversation beside the files, commands, previews, and execution records it produces.

**中文** · Crossnode 将本地项目、Agent 对话、命令执行、终端和浏览器预览整合到一个 Windows 工作台，支持本地及通过 SSH 连接的 Agent，让对话与实际工作相连。

> **Windows x64 · Active development**<br>
> Get the installed build from [Releases](https://github.com/ATtacK030130/CrossNode/releases/latest), or build from source below. Existing source-build users should follow the [data adoption instructions](docs/APP_UPDATES.md) before their first installed launch. Agent compatibility depends on the installed CLI, account, and provider configuration; fixture tests do not establish compatibility with every live model or CLI version.

**macOS adaptation:** separate Apple Silicon and Intel preview builds are under development. The port includes a WKWebView Owner shell, local Agent execution, a real POSIX terminal, system file selection, and a Chromium task browser. See the [Mac build instructions and acceptance status](docs/MACOS.md). These experimental ad-hoc builds are separate from the stable Windows installer; Developer ID signing, notarization, and Mac automatic updates remain pending.

## Inside the workbench

| **Talk & coordinate** | **Execute & inspect** | **Connect & continue** |
| :--- | :--- | :--- |
| Agent profiles and conversations | Project file tools, diffs, and restore checks | Local and SSH-connected execution nodes |
| Session history and recovery flows | Commands with operation receipts | MCP bridge to the local execution host |
| Character portraits and interaction animations | Embedded terminals and project HTML previews | Separate CLI and provider configuration |

### A familiar place for different agents

<table>
  <tr>
    <td align="center" width="33%">
      <img src="packages/workbench/src/assets/claude/portrait.png" width="88" height="88" alt="Crossnode's Claude-themed character"><br>
      <strong>Claude Code</strong><br>
      <sub>Session adapter</sub>
    </td>
    <td align="center" width="33%">
      <img src="packages/workbench/src/assets/codex/squad-card/portrait-256.webp" width="88" height="88" alt="Crossnode's Codex-themed character"><br>
      <strong>Codex</strong><br>
      <sub>Session adapter</sub>
    </td>
    <td align="center" width="33%">
      <img src="packages/workbench/src/assets/deepseek/portrait.png" width="88" height="88" alt="Crossnode's DeepSeek-themed character"><br>
      <strong>DeepSeek Harness</strong><br>
      <sub>Session adapter</sub>
    </td>
  </tr>
</table>

Agent CLIs, provider accounts, and model access are configured separately. Crossnode does not provide model subscriptions or API credentials. Character illustrations are project artwork, not vendor endorsements.

**Built with** React · TypeScript · SQLite · Tauri · Rust native helpers

## Build on Windows

### 1. Prepare your machine

| Requirement | Used for |
| :--- | :--- |
| **Windows**, Git, **Node.js 24.x** with npm | Source checkout and application runtime |
| **Rust MSVC toolchain** and Cargo | Native helpers and desktop shell; Rust edition 2024 |
| **Visual Studio Build Tools**, Desktop development with C++, Windows SDK | Native Windows compilation |
| **Microsoft Edge WebView2 Runtime** | Desktop shell |
| **Microsoft Edge** | Browser automation and browser tests |
| OpenSSH · optional | SSH-connected nodes |
| FFmpeg + FFprobe · optional | Local media processing; binaries are not distributed here |

### 2. Build and launch

Run these commands from a directory of your choice:

```powershell
git clone https://github.com/ATtacK030130/CrossNode.git
cd Crossnode
npm ci --ignore-scripts
npm run check
npm run build:native
npm run build:remote
npm run build:workbench
npm run build:desktop
.\Start-Crossnode.cmd
```

The build scripts use Cargo from `PATH`, or the project-local toolchain under `.crossnode/toolchains` when present. As an alternative to an existing Rust installation, `scripts/setup-rust.ps1` installs the configured Rust toolchain there from the official Rust distribution service without changing the global `PATH`.

> **Keep the checkout with your build.**<br>
> The executable in `dist/native/` uses the local Node installation, the checkout, `dist/workbench`, and the bundled host. Copying the EXE alone to another machine is not supported. Rebuild after moving the checkout or changing its runtime installation.

Close and reopen Crossnode to load a newly built host. An executable update staged while the app is open is applied by the launcher on the next start.

### Installed builds and updates

The Windows installer build includes its own Node runtime and uses signed GitHub Release updates. Settings → About & updates provides manual download and restart/install controls; installation waits for idle tasks and a successful Host shutdown. Development builds keep the source-based workflow above. See [installation, data preservation and release instructions](docs/APP_UPDATES.md). A published signed installer is required before in-app updates can be used.

<details>
<summary><strong>Prefer the browser workbench?</strong></summary>

Run `npm run workbench`. The command prints a private launch-file location containing its login URL. Treat that file and URL as credentials.

</details>

## Configure your first project

**01 · Choose a project**<br>
Open Crossnode and select or register your project directory.

**02 · Connect an agent**<br>
Configure a local agent profile or an SSH-connected node with an installed agent CLI.

For a source workbench whose SSH route needs an HTTP CONNECT proxy, put an exact `host:port` to proxy URL mapping in `.crossnode/ssh-http-proxies.json`, for example `{"203.0.113.20:22":"http://127.0.0.1:8080"}`. Unlisted destinations go direct. The chosen proxy must accept CONNECT to the SSH port; Crossnode keeps the original node address and host fingerprint and does not fall back to a direct dial for a mapped destination. Changes apply to new SSH connections; remove the entry to restore direct routing.

**03 · Choose a model**<br>
Complete the agent/provider's own authentication and choose its model.

**04 · Start working**<br>
Create a conversation and select the permissions appropriate to the task.

### Your data and execution boundaries

- **Local application state.** By default, data lives outside the checkout under `%LOCALAPPDATA%/CrossnodeWorkstation/workbenches/`. A different checkout can have a different workbench identity. Back up this data to preserve conversations and settings; do not commit it to Git.
- **Your operating-system permissions.** Commands execute with the OS user's privileges. Permission scopes and project path checks are not an OS sandbox against malicious code running as that same user.
- **Your configured provider.** Files, tool outputs, and agent messages may be sent to the model provider. Review its terms and data policies before using private projects.

## Development and validation

```powershell
npm run check
npm test
```

`npm test` builds the native helpers and remote bundles, then runs the suite serially. Tests use temporary projects and fixtures rather than requiring model credentials. Some tests require Windows, Edge, or optional media tools; environment-specific tests may skip when their prerequisites are absent. A successful source build does not replace interactive desktop testing or a live agent round trip.

| Command | Purpose |
| :--- | :--- |
| `npm run build:native` | Platform-native execution, file-picker, and terminal helpers |
| `npm run build:remote` | MCP and remote agent runners |
| `npm run build:workbench` | React frontend |
| `npm run build:desktop` | Desktop host and Tauri shell |
| `npm run doctor` | Local runtime/tool availability |
| `npm run smoke:desktop` | Isolated native desktop smoke check on Windows or macOS |
| `npm run build:macos` | Experimental ad-hoc signed Mac app for the current architecture |
| `npm run contracts` | Generated contract/schema artifacts |

For a frontend change, rebuild the workbench. For a host or native change, rebuild the corresponding bundles and desktop host before restarting. Source files, built artifacts, and a running process are separate states.

<details>
<summary><strong>Repository map</strong></summary>

```text
packages/contracts/     Tool and API contracts
packages/p0-host/       Local file/command execution and operation storage
packages/coordinator/   Projects, nodes, profiles, conversations, and browsers
packages/mcp-bridge/    MCP-to-host bridge
packages/agent-host/    Agent runners and integration protocols
packages/workbench/     React frontend
native/                 Rust native helpers and desktop shell
scripts/                Build and development utilities
tests/                  Unit, integration, and browser tests
```

</details>

<details>
<summary><strong>Clean source packaging and advanced connections</strong></summary>

To prepare another clean source copy, run `npm run package:source -- --output <new-directory>` (add `--zip` on Windows for a ZIP archive). The packager uses an explicit source allowlist, refuses links and unexpected credential/runtime files, and writes a SHA-256 manifest next to the output. Review the result before publishing; automated scanning cannot prove that arbitrary project content contains no sensitive information.

The advanced `frontend:connect` CLI requires an explicit SSH target: `--host`, `--user`, `--remote-root`, and `--remote-claude`. Add `--plan` to inspect the configuration without connecting. Desktop node settings are independent of this CLI.

</details>

Generated builds, runtime data, development scratch work, and credentials are excluded from source distribution. When reporting issues, include reproducible steps and redacted logs. Do not attach access tokens, private launch URLs, or conversation databases.

## License

**MIT** · Crossnode source code and its included project character images, videos, and interaction animations are available under the [MIT License](LICENSE).

Dependencies retain their own licenses and terms; see [Third-party notices](THIRD_PARTY_NOTICES.md). Product and company names identify integrations and do not imply endorsement.

---

<p align="center"><strong>Crossnode</strong><br><sub>Your agents. Your projects. One workbench.</sub></p>
