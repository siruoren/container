#!/bin/sh
# Copyright The container authors
# SPDX-License-Identifier: Apache-2.0
set -eu
umask 077
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
root=${CONTAINER_DOCKER_ROOT:-"$HOME/.local/share/container-intel/docker"}
client=$root/client
[ "$(id -u)" != 0 ] && [ -x "$client/bin/docker" ] || { printf 'Install the private Docker client as the current user first.\n' >&2; exit 1; }
for dir in "$client" "$client/libexec" "$client/cli-plugins"; do [ ! -L "$dir" ] || exit 1; done
for file in engine.mjs desktop.mjs ports.mjs ports-guest.mjs network.mjs; do
  install -m 600 "$here/$file" "$client/libexec/$file"
done
# Use the isolated client tree even if the source checkout moves.
cat > "$client/cli-plugins/docker-desktop" <<'EOF'
#!/bin/sh
set -eu
export CONTAINER_DOCKER_ROOT=$(CDPATH='' cd -P -- "$(dirname "$0")/../.." && pwd -P)
exec node "$CONTAINER_DOCKER_ROOT/client/libexec/desktop.mjs" "$@"
EOF
chmod 700 "$client/cli-plugins/docker-desktop"
