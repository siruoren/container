#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Runs in the locked amd64 Alpine build container. Keep the original source path
# and build identity, including the values which appear in /proc/version.
set -eu
cd /tmp
version=6.18.56
archive="/out/linux-$version.tar.xz"
printf '%s  %s\n' 4633bbda2ab95eaf2a7af4041236451d6759c72e6946265531af4b3aacefbf89 "$archive" | sha256sum -c -
tar -xJf "$archive"
cd "linux-$version"
export KBUILD_BUILD_TIMESTAMP='Mon Dec 21 09:13:23 UTC 2026'
export KBUILD_BUILD_USER=root KBUILD_BUILD_HOST=usb-kernel-builder KBUILD_BUILD_VERSION=1
export LC_ALL=C TZ=UTC
cp /out/locked.config .config
make olddefconfig
if ! cmp -s /out/locked.config .config; then
  diff -u /out/locked.config .config || true
  printf '%s\n' 'Kconfig drift. Check the source, image and toolchain against lock/.' >&2
  exit 1
fi
for option in USB_SUPPORT USB USBIP_CORE USBIP_VHCI_HCD DEVTMPFS SYSFS UNIX VIRTIO_FS \
  HID_SUPPORT HID HID_GENERIC USB_HID HIDRAW INPUT INPUT_EVDEV INPUT_JOYDEV JOYSTICK_XPAD; do
  grep -qx "CONFIG_${option}=y" .config || { printf 'Missing built-in CONFIG_%s\n' "$option" >&2; exit 1; }
done
if [ "${VERIFY_ONLY:-0}" = 1 ]; then exit 0; fi
make -s -j"$(nproc)" bzImage
cp .config /out/kernel.config
cp arch/x86/boot/bzImage /out/bzImage
