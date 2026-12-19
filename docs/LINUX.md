# Linux source build (preview)

The first target is Arch Linux on x86-64. The recipe also accepts native aarch64 builds; neither architecture is a prebuilt distribution. Use an ordinary user account, Node **24.x** with npm, and a current stable Rust toolchain (edition 2024). npm and Cargo use the checked-in lockfiles; the first build needs network access unless dependencies are cached.

## Arch: build a local package

Start with the **complete checkout or extracted source tree containing this guide**. This is an in-tree recipe, not an AUR download of an older tag. It builds the sources next to the recipe, including your local edits.

```sh
sudo pacman -S --needed base-devel git rust pkgconf gtk3 webkit2gtk-4.1 xdg-utils
# Provide Node.js 24.x (either via system package or fnm/nvm/mise + CROSSNODE_NODE):
# sudo pacman -S --needed nodejs-lts-krypton npm
# Recommended for sandboxed commands, task browsers, and the Owner browser window:
sudo pacman -S --needed bubblewrap chromium
cd packaging/arch
makepkg -Csi
```

`-C` starts with a clean makepkg source directory. `check()` uses a fresh temporary home and the staged package to check first launch, private authentication and shutdown without a display. The package installs under `/opt/crossnode`, with `/usr/bin/crossnode` and an application-menu entry. It does **not** force-replace Arch's rolling `nodejs` package: it automatically picks up Node 24 from `CROSSNODE_NODE`, your active `PATH` (`fnm`/`nvm`/`mise`), or `/usr/bin/node` (`nodejs-lts-krypton`).

- `crossnode`: Tauri desktop with WebKitGTK 4.1.
- `crossnode --no-dmabuf`: disable WebKitGTK DMA-BUF rendering for this launch, useful for blank windows on some Wayland/NVIDIA setups.
- `crossnode --browser`: bypass WebKitGTK and open a dedicated Chromium window. Closing the window stops the foreground Host. This mode requires a graphical Chromium installation, not a headless-shell binary.
- `crossnode --browser --no-open`: run only the Host; stop it with Ctrl+C. The ready JSON reports a private `launch_file`. Open its **one-time `launch_url`**, not the bare `endpoint`, in a separate browser profile. Do not share that file or URL. Cookies for `127.0.0.1` are not isolated by port.

## Direct build (no system Node replacement required)

Activate Node 24 on `PATH` (for example via fnm, nvm or mise) and check `node -v` and `npm -v`. A browser-only build does not require the Tauri/GTK development libraries. On Debian/Ubuntu, for the desktop install `build-essential pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev librsvg2-dev xdg-utils` in addition to the toolchain.

From the source root:

```sh
npm ci --ignore-scripts
npm run check
npm run build:native
npm run build:remote
npm run build:workbench
# Choose one:
node scripts/workbench.ts --browser          # or append --no-open
# Or build the native desktop, then launch it:
npm run build:desktop
./dist/native/crossnode-desktop
```

For a local test pass after building the helpers, run:

```sh
node --test tests/linux-host.test.ts tests/platform-paths.test.ts tests/macos-host.test.ts tests/macos-terminal.test.ts tests/agent-connection-tests.test.ts tests/installed-workbench-storage.test.ts
# After the desktop build, in a graphical session:
npm run smoke:desktop
```

The POSIX worker and PTY integration cases in `macos-*.test.ts` also run on Linux. The desktop smoke checks window creation, Owner page load, streamed browser mode and Host cleanup; it is not interactive acceptance.

## State and limitations

- Installed state: `${XDG_DATA_HOME:-$HOME/.local/share}/CrossnodeWorkstation/installed/stable` (relative XDG paths are ignored). `CROSSNODE_INSTALLED_DATA` can point to an absolute, private state location outside the installation. Let Crossnode initialize it; do not pre-create an empty `stable` directory.
- Source builds use separate `workbenches/<checkout hash>` directories. Existing `~/CrossnodeWorkstation/workbenches/<checkout hash>` data remains in place if that checkout has no XDG copy. To adopt an existing configuration **before the first installed launch**, close Crossnode and run `node /opt/crossnode/scripts/adopt-workbench.ts --config /absolute/path/to/host.json` with the default installed data location. Keep the original data in place.
- The connection service uses a private directory below `XDG_RUNTIME_DIR` or a short per-UID directory under `/tmp`. Install `bubblewrap` for workspace and offline sandboxing; if namespaces are unavailable, check the reported sandbox backend before relying on isolation.
- Choose `CROSSNODE_BROWSER_EXECUTABLE=/usr/bin/chromium` to override browser detection. Task browsers and `--browser` enable Linux Chromium sandboxing by default; on `linux-hardened` kernels (`unprivileged_userns_clone=0`) or containers without user namespaces, set `CROSSNODE_LINUX_BROWSER_NO_SANDBOX=1` to opt out. Register local previews as project services; arbitrary loopback command ownership detection is not enabled on Linux.
- Enter project paths manually. Windows DPAPI password persistence and signed in-app desktop updates are not available here. Use SSH keys or session credentials and update via the package manager or rebuild from source.
