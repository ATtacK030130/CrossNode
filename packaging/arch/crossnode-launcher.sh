#!/usr/bin/env bash
set -euo pipefail

root=${CROSSNODE_ROOT:-/opt/crossnode}
browser=false
args=()
while (($#)); do
  case "$1" in
    --browser) browser=true ;;
    --no-dmabuf) export WEBKIT_DISABLE_DMABUF_RENDERER=1 ;;
    --help|-h)
      printf '%s\n' 'Usage: crossnode [--browser [--no-open]] [--no-dmabuf] [--config /absolute/host.json]' \
        '  --browser    Run the Host in the foreground with an isolated Chromium window' \
        '  --no-open    Only report the private launch file location; stop with Ctrl+C' \
        '  --no-dmabuf  Disable WebKitGTK DMA-BUF rendering (Wayland/NVIDIA)'
      exit 0 ;;
    --) shift; args+=("$@"); break ;;
    *) args+=("$1") ;;
  esac
  shift
done

unset NODE_OPTIONS NODE_PATH NODE_INSPECT_RESUME_ON_START V8_FLAGS
resolve_node24() {
  local candidate major
  for candidate in "${CROSSNODE_NODE:-}" "$root/node" "$(command -v node || true)" "/usr/bin/node"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      major="$("$candidate" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
      if [[ "$major" == "24" ]]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    fi
  done
  return 1
}
if ! node="$(resolve_node24)"; then
  found="$(command -v node >/dev/null 2>&1 && node -v 2>/dev/null || printf 'not found')"
  printf '%s\n' "Crossnode requires Node.js 24.x (detected: $found)." \
    'Install nodejs-lts-krypton, activate Node 24 via fnm/nvm/mise, or set CROSSNODE_NODE=/absolute/path/to/node24.' >&2
  exit 1
fi
export CROSSNODE_NODE="$node" CROSSNODE_ROOT="$root"
export PATH="${node%/*}:$PATH"
if $browser; then
  cd "$root"
  export CROSSNODE_PACKAGED=1
  exec "$node" dist/native/workbench-host.mjs --browser "${args[@]}"
fi
exec "$root/dist/native/crossnode-desktop" "${args[@]}"
