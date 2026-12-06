#!/bin/sh
set -eu
crossnode_source=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
crossnode_binary="$crossnode_source/dist/native/crossnode-desktop"
if [ ! -x "$crossnode_binary" ]; then
  printf '%s\n' 'Build Crossnode first: npm ci --ignore-scripts && npm run build:native && npm run build:remote && npm run build:workbench && npm run build:desktop' >&2
  exit 1
fi
cd "$crossnode_source"
export CROSSNODE_WORKBENCH_ASSETS="$crossnode_source/dist/workbench"
exec "$crossnode_binary" "$@"
