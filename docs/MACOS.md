# macOS adaptation

Crossnode's macOS port targets Apple Silicon (`arm64`) and Intel (`x64`) as separate native builds, on **macOS 13.5 or newer**. The minimum follows the bundled Node 24 runtime, rather than Tauri's lower default. The current Mac packaging command produces an **experimental ad-hoc signed `.app.zip`**. It does not create a notarized Developer ID release, an App Store application, or a macOS automatic-update feed. Windows releases and their signing identity remain separate.

## Build on a Mac

Build the integrated macOS preview from `main`. The [macOS preview checks](https://github.com/ATtacK030130/CrossNode/actions/workflows/macos.yml) provide separate `macos-preview-arm64` and `macos-preview-x64` CI artifacts on successful builds, including Claude fork regression checks against compacted history; they are test downloads, separate from Windows Releases.

Install the Xcode command-line tools (`xcode-select --install`), Git, Node 24.x/npm, and the stable Rust toolchain. Use a native arm64 Node/Rust installation for Apple Silicon, or native x64 installations on Intel. Build each architecture on its matching runner; this command does not produce a universal application or package host-architecture dependencies as another architecture.

```sh
git clone https://github.com/ATtacK030130/CrossNode.git
cd Crossnode
npm ci --ignore-scripts
npm run check
npm run build:native
npm run build:remote
npm run build:workbench
npm run build:desktop
```

The source-build desktop uses your local Node installation and checkout. Agent CLIs and their provider logins must be installed/configured separately. Install Google Chrome or Microsoft Edge to use the task browser. The macOS Owner interface uses WKWebView; task pages use the controlled Chromium stream viewer, rather than the Windows WebView2/CDP child-view implementation.

Local HTTP previews started by a running project command are recognized through macOS listener and process metadata. A server from another project or an unrelated process is not adopted merely because it listens on localhost. Navigation rechecks the command's ownership; stopping the command invalidates its preview.

## Build the standalone test application

```sh
npm run build:macos -- --out ./dist/macos-test-1
```

Choose an unused output directory. The command stages a new runtime under `.crossnode/installer-builds/<uuid>`, builds the Tauri app on the current Mac architecture, and writes these files to the output directory:

- `Crossnode_<version>_arm64.app.zip` or `Crossnode_<version>_x64.app.zip`.
- `build-report.json`, including archive size/hash, target architecture, and explicit `experimental: true`, `code_signing: "ad-hoc"`, `notarized: false`, `updates_enabled: false` fields.

Unzip the archive using Archive Utility, or `ditto -x -k <archive> <new-directory>`. Keep the entire `Crossnode.app` bundle intact and move it to `/Applications` (or test moving it to a directory containing spaces before acceptance).

### First launch & Gatekeeper notice

Because preview builds are **ad-hoc signed** and not Apple-notarized, browsers attach `com.apple.quarantine` to the downloaded archive. On first launch, macOS (especially macOS 15 Sequoia and newer) may display **"Apple could not verify 'Crossnode'"** or **"Crossnode is damaged and can't be opened"**. This is expected Gatekeeper behavior rather than a corrupt package. Approve **only** `Crossnode.app` without disabling Gatekeeper globally:

- **Terminal (recommended, also clears the "damaged" prompt):**
  ```sh
  xattr -dr com.apple.quarantine /Applications/Crossnode.app
  ```
  (Replace `/Applications/Crossnode.app` with the actual path if launched from another folder.)
- **System Settings:** Double-click `Crossnode.app` once to trigger the prompt, then open **System Settings → Privacy & Security**, scroll to the Security section, and click **Open Anyway**.

Do not disable Gatekeeper globally (`spctl --master-disable`).

The bundle layout is:

```text
Crossnode.app/Contents/
  MacOS/crossnode-desktop
  Info.plist
  Resources/runtime/
    node
    dist/native/workbench-host.mjs
    dist/native/connection-service.mjs
    dist/native/connection-worker.mjs
    dist/native/crossnode-terminal-<content-hash>
    dist/native/crossnode-terminal.json
    dist/workbench/
    dist/remote/
    node_modules/
    packages/
    scripts/
    licenses/
    runtime-manifest.json
```

The runtime has no conversations, accounts, development caches, or release keys. Node is downloaded only from the pinned official distribution and checked against the matching `SHASUMS256.txt` archive entry. Production npm dependencies are installed from the lockfile with lifecycle scripts disabled; `.bin` links are omitted. The runtime manifest rejects links and covers file hashes and POSIX modes. Nested Mach-O files are ad-hoc signed first; signing can change executable bytes, so the terminal content-addressed name and full manifest are refreshed before the outer app is signed. The packaged Node then checks dependency loading, relocated paths, application version, runtime hashes, and executable modes.

## Data and credentials

macOS uses `~/Library/Application Support/CrossnodeWorkstation/` for application data, outside the signed app bundle. Preserve this directory to retain local state. Workbench directories for source checkouts and installed builds are distinct; use the documented adoption workflow rather than copying an active SQLite database.

Windows DPAPI-encrypted credentials and release-key vaults cannot be transferred as working macOS credentials. Configure provider login and SSH authentication on the Mac. The runtime package does not distribute Agent account credentials or subscriptions. Agents can still send configured project context to the selected provider; local storage does not imply local model inference.

The preview does not yet provide Crossnode-managed Keychain persistence for saved SSH passwords, or a LaunchAgent for automatic login startup. Use supplied session credentials or existing SSH keys, and launch the app manually. These gaps are separate from a provider CLI's own login storage.

## Acceptance and formal distribution

Windows-hosted type/configuration tests do not establish macOS binary compatibility. Before calling a Mac build supported, run the macOS CI/native tests and an isolated packaged-app smoke on **both architectures**, then exercise the visible app on a Mac:

1. Launch the relocated app from Finder, open a project, send a message with a configured Agent, and verify tool operations reach that project.
2. Open a local PTY, confirm `test -t 0`, type Chinese/Latin text, resize it, and close it without leaving the shell or descendants running.
3. Open the system folder/file picker, cancel once, select a path containing spaces, and confirm it stays correctly bound to the Owner action.
4. Open a task page, navigate, type, scroll, resize the panel repeatedly, and confirm the same task page remains usable. Verify Owner dialogs do not leak input into the task page.
5. Quit and reopen, verify state restoration and clean Host shutdown, and check the application does not depend on the source checkout, a developer's Node path, or terminal-only PATH settings.

Formal public Mac distribution still needs a Developer ID Application identity, separate Apple notarization credentials, correct nested executable entitlements/signing, successful Gatekeeper acceptance, and a dedicated signed macOS update path. The initial build deliberately clears Apple publishing credentials and Tauri updater secrets; it cannot silently publish, notarize, or reuse the Windows `latest.json` feed. Do not upload the experimental artifact as an already-notarized release.

Primary references: [Tauri macOS application bundles](https://v2.tauri.app/distribute/macos-application-bundle/), [Tauri macOS signing and notarization](https://v2.tauri.app/distribute/sign/macos/), [Node 24 migration and macOS minimum](https://github.com/nodejs/nodejs.org/blob/main/apps/site/pages/en/blog/migrations/v22-to-v24.mdx).
