# Third-party notices

The MIT license in this repository covers Crossnode's own code and included project assets. It does not relicense dependencies, external agent applications, browser runtimes, or vendor services.

## Project artwork and media

The maintainer has confirmed the right to publicly distribute the built-in Claude-, Codex-, and DeepSeek-themed character images, videos, and interaction animations in `packages/workbench/src/assets/` under this project's MIT license, including their project-generated derivatives. Product names and marks identify integrations; this project is not endorsed by those vendors and does not grant rights to their trademarks.

## JavaScript dependencies

The following direct-dependency inventory was checked against the installed package metadata or license files. Exact versions and transitive dependencies are recorded in `package-lock.json`. License texts shipped by each package remain authoritative and must be retained when redistributing those packages or bundled portions.

| Package | Declared license / terms |
| --- | --- |
| `@anthropic-ai/claude-agent-sdk` | Package declares `SEE LICENSE IN README.md`; its README refers to Anthropic's Commercial Terms of Service. See the package's own notices and terms. It is not covered by Crossnode's MIT license. |
| `@modelcontextprotocol/sdk` | MIT |
| `@xterm/addon-fit`, `@xterm/xterm` | MIT |
| `ajv` | MIT |
| `diff` | BSD-3-Clause |
| `ignore` | MIT |
| `lottie-web` | MIT |
| `playwright-core` | Apache-2.0 |
| `react`, `react-dom` | MIT |
| `smol-toml` | BSD-3-Clause |
| `ssh2` | MIT, as stated in its `LICENSE` file |
| `temml` | MIT |
| `ws` | MIT |
| `yaml` | ISC |
| `zod` | MIT |
| `@types/node`, `@types/react`, `@types/react-dom`, `@types/ssh2`, `@types/ws` | MIT |
| `esbuild`, `prettier` | MIT |
| `typescript` | Apache-2.0 |

This is an inventory of direct dependencies, not a replacement for the full notices of a binary distribution. Dependency packages are fetched during installation; `node_modules/` is not part of the source repository. Generated bundle license sidecars should be kept with any distributed bundles.

## Native dependencies

Rust dependencies are recorded in each crate's `Cargo.toml` and `Cargo.lock` under `native/`. They include Tauri, Tauri plugins, Microsoft Windows/WebView2 bindings, Serde JSON, UUID, and Base64, together with their transitive dependencies. They retain the licenses supplied by their respective crates. Building an application does not make those dependencies subject to Crossnode's MIT license. A binary distributor must collect and preserve the notices for the exact resolved crates and bundled runtime components.

## External software and services

- Claude Code, Codex, DeepSeek Harness, their SDKs and model providers are separately installed or configured integrations. Their software, account, subscription, and service terms continue to apply.
- Microsoft Edge and WebView2 are separately installed prerequisites with Microsoft's own terms. Their installers are not included here.
- FFmpeg and FFprobe are optional locally installed tools. This source repository does not distribute their executables. FFmpeg's applicable license depends on its build configuration; obtain and use those tools under their own distribution terms.
- Node.js, Rust/Cargo, Visual Studio Build Tools, Git, and OpenSSH retain their own licenses and notices.

Do not infer an endorsement, affiliation, trademark license, or right to redistribute an external binary from the availability of a Crossnode integration.
