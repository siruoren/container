#!/bin/sh
# Copyright The container authors
# SPDX-License-Identifier: Apache-2.0
# Build from locked inputs on an Intel Mac with a running container service.
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
output=${CONTAINER_USB_ROOT:-"$HOME/.local/share/container-intel/usb"}
cli=${CONTAINER_CLI:-container}
if [ "$(uname -m)" != x86_64 ]; then
  printf '%s\n' 'The bundled USB kernel build supports linux/amd64 only.' >&2
  exit 1
fi
umask 077
mkdir -p "$output/main/x86_64"
output=$(cd "$output" && pwd)
work=$(mktemp -d "$output/build-XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/packages"

# Use the cached tag only when it points at the exact amd64 OCI manifest.
digest=sha256:9db2934886712d877c932e07249c75a59e6ca27adfbccc05261987a17bef2d63
image=alpine:3.22
matches_image() {
  "$cli" image inspect "$1" 2>/dev/null | node -e '
    const text = require("node:fs").readFileSync(0, "utf8")
    const match = text && JSON.parse(text)[0]?.variants?.some(v => v.platform?.os === "linux" && v.platform.architecture === "amd64" && v.digest === process.argv[1])
    process.exit(match ? 0 : 1)' "$digest"
}
if ! matches_image "$image"; then
  image="docker.io/library/alpine@$digest"
  if ! matches_image "$image"; then
    if [ "${OFFLINE:-0}" = 1 ]; then
      printf '%s\n' 'Load alpine-amd64.oci.tar into the runtime before running offline.' >&2
      exit 1
    fi
    "$cli" image pull --platform linux/amd64 "$image"
  fi
  matches_image "$image" || { printf '%s\n' 'Wrong Alpine amd64 manifest' >&2; exit 1; }
fi

# Only verified artifacts are staged. Never install every file in a user cache.
fetch_locked() {
  expected=$1
  target=$2
  url=$3
  if [ ! -f "$target" ]; then
    if [ "${OFFLINE:-0}" = 1 ]; then printf 'Missing offline file %s\n' "$target" >&2; exit 1; fi
    curl -fLsS --retry 3 --retry-all-errors -o "$work/download" "$url"
    printf '%s  %s\n' "$expected" "$work/download" | shasum -a 256 -c - >/dev/null
    mv "$work/download" "$target"
  fi
  printf '%s  %s\n' "$expected" "$target" | shasum -a 256 -c - >/dev/null
}
while read -r hash package; do
  cache="$output/main/x86_64/$package"
  fetch_locked "$hash" "$cache" "https://dl-cdn.alpinelinux.org/alpine/v3.22/main/x86_64/$package"
  ln "$cache" "$work/packages/$package"
done < "$here/lock/packages.sha256"

xcrun clang -Wall -Wextra -O2 -fblocks -fobjc-arc -framework Foundation -framework IOKit -framework IOUSBHost "$here/host.m" -o "$work/host"
"$work/host" selftest
cp "$here/guest.c" "$here/guest-test.c" "$here/kernel.sh" "$work/"
# Never silently reuse a pre-HID kernel when the locked driver set has changed.
if [ ! -s "$output/bzImage" ] || ! cmp -s "$output/kernel.config" "$here/lock/linux-amd64.config" ||
   [ "${REBUILD_KERNEL:-0}" = 1 ] || [ "${VERIFY_ONLY:-0}" = 1 ]; then
  source=linux-6.18.56.tar.xz
  fetch_locked 4633bbda2ab95eaf2a7af4041236451d6759c72e6946265531af4b3aacefbf89 "$output/$source" "https://cdn.kernel.org/pub/linux/kernel/v6.x/$source"
  ln "$output/$source" "$work/$source"
  cp "$here/lock/linux-amd64.config" "$work/locked.config"
fi
"$cli" run --rm --progress none --platform linux/amd64 -c "${USB_BUILD_CPUS:-6}" -m "${USB_BUILD_MEMORY:-8G}" \
  --volume "$work:/out" --env "VERIFY_ONLY=${VERIFY_ONLY:-0}" "$image" sh -ec '
  apk --no-network --no-cache --repositories-file /dev/null add /out/packages/*.apk >/tmp/apk.log
  gcc --version | head -1
  cc -std=c11 -Wall -Wextra -Werror -O2 -static -o /out/guest /out/guest.c
  cc -std=c11 -Wall -Wextra -Werror -O2 -static -o /tmp/guest-test /out/guest-test.c
  /tmp/guest-test
  if [ -f /out/locked.config ]; then sh /out/kernel.sh; fi
'
if [ "${VERIFY_ONLY:-0}" = 1 ]; then
  printf '%s\n' 'Source, image, packages, helpers and kernel configuration verified.'
  exit 0
fi
mkdir -p "$output/bin"
install -m 0755 "$work/guest" "$work/usb-guest"
mv "$work/usb-guest" "$output/bin/usb-guest"
for file in host bzImage kernel.config; do
  if [ -f "$work/$file" ]; then mv "$work/$file" "$output/$file"; fi
done
shasum -a 256 "$output/bzImage" "$output/bin/usb-guest" "$output/host"
printf 'USB runtime ready in %s\n' "$output"
