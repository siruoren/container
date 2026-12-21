#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Install only into the CLI's designated user plugin directory.
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
root=${CONTAINER_INSTALL_ROOT:-"$HOME/.local/share/container-intel/install"}
[ -x "$root/bin/container" ] || { printf 'Set CONTAINER_INSTALL_ROOT to an installed runtime.\n' >&2; exit 1; }
plugins=$root/libexec/container-plugins
for command in compose buildx docker; do
  dir=$plugins/$command
  if [ -L "$dir" ] || { [ -e "$dir" ] && [ ! -f "$dir/.container-intel-plugin" ]; }; then
    printf 'Existing plugin left unchanged: %s\n' "$dir" >&2
    exit 1
  fi
done
for command in compose buildx docker; do
  dir=$plugins/$command
  mkdir -p "$dir/bin"
  touch "$dir/.container-intel-plugin"
  install -m 0755 "$here/container-plugin.sh" "$dir/bin/$command"
  name="Docker $command"
  if [ "$command" = docker ]; then name='Docker CLI'; fi
  printf 'abstract = "Run %s with the container-intel context"\nauthor = "Container Intel"\nversion = 0.1\n' "$name" > "$dir/config.toml"
done
