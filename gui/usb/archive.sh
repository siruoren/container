#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Archive only named inputs and the tested binaries. Never include GUI logs or runtime data.
set -eu
umask 077
recipe=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
root=${CONTAINER_USB_ROOT:-"$HOME/.local/share/container-intel/usb"}
root=$(cd "$root" && pwd)
name=container-usb-hid-amd64-6.18.56.tar
out=$(dirname "$root")
if [ -e "$out/$name" ] || [ -e "$out/$name.sha256" ]; then
  printf 'An archive already exists at %s/%s\n' "$out" "$name" >&2
  exit 1
fi
stage=$(mktemp -d "$out/usb-archive-XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/recipe/lock" "$stage/main/x86_64" "$stage/bin"
cp "$recipe"/*.c "$recipe"/*.m "$recipe"/*.sh "$recipe/README.md" "$stage/recipe/"
cp "$recipe"/lock/*.config "$recipe"/lock/*.sha256 "$stage/recipe/lock/"
while read -r hash file; do ln "$root/$file" "$stage/$file"; done < "$recipe/lock/artifacts.sha256"
while read -r hash file; do ln "$root/main/x86_64/$file" "$stage/main/x86_64/$file"; done < "$recipe/lock/packages.sha256"
(cd "$stage" && shasum -a 256 -c recipe/lock/artifacts.sha256)
(cd "$stage/main/x86_64" && shasum -a 256 -c ../../recipe/lock/packages.sha256 >/dev/null)
COPYFILE_DISABLE=1 tar -cf "$stage/$name" -C "$stage" recipe main bin alpine-amd64.oci.tar vminit-amd64.oci.tar linux-6.18.56.tar.xz kata-bzImage base.config kernel.config bzImage host
(cd "$stage" && shasum -a 256 "$name" > "$name.sha256")
mv "$stage/$name" "$stage/$name.sha256" "$out/"
printf 'Saved %s/%s\n' "$out" "$name"
