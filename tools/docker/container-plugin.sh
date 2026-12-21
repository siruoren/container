#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# A container CLI plugin receives all arguments after the plugin name verbatim.
set -eu
root=${CONTAINER_DOCKER_ROOT:-"$HOME/.local/share/container-intel/docker"}
docker=$root/client/bin/docker
if [ ! -x "$docker" ]; then
  printf '%s\n' 'Install the Docker tools with tools/docker/install-client.sh and run node tools/docker/engine.mjs start first.' >&2
  exit 1
fi
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH
case "${0##*/}" in
  docker) exec "$docker" --context container-intel "$@" ;;
  compose|buildx) exec "$docker" --context container-intel "${0##*/}" "$@" ;;
  *) exit 2 ;;
esac
