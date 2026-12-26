#!/bin/sh
# container USB/HID 增强组件独立安装脚本（与主安装脚本 install-offline.sh 分离）
#
# 用于安装随 USB 工作流发布的 usb-runtime.tar.gz（内含 host 助手、
# usb-guest 接收器与增强内核 6.18.56-container-usb-hid）。
#
# 用法：./install-usb.sh [usb-runtime.tar.gz 的路径，默认当前目录]
# 卸载：rm -rf ~/.local/share/container-intel/usb

set -euo pipefail

fail() {
    echo "❌ $*" >&2
    exit 1
}

[ "$(uname -m)" = "x86_64" ] || fail "本组件仅支持 Intel（x86_64）Mac，当前架构：$(uname -m)"

TARBALL="${1:-usb-runtime.tar.gz}"
[ -f "${TARBALL}" ] || fail "找不到 ${TARBALL}，请与本脚本放在同一目录，或传入 tar 包路径"

USB_ROOT="${HOME}/.local/share/container-intel/usb"
mkdir -p "${USB_ROOT}"
rm -rf "${USB_ROOT}/host" "${USB_ROOT}/bin" "${USB_ROOT}/bzImage" "${USB_ROOT}/kernel.config"
tar -xzf "${TARBALL}" -C "${USB_ROOT}"
chmod 755 "${USB_ROOT}/host" "${USB_ROOT}/bin/usb-guest" 2>/dev/null || true
chmod 600 "${USB_ROOT}/kernel.config" 2>/dev/null || true

echo "✅ USB/HID 增强组件已安装到 ${USB_ROOT}"
echo "   - 新建虚拟机时控制台会自动选用增强内核（6.18.56-container-usb-hid）"
echo "   - 虚拟机：在详情页「USB 设备」选择外设接入；容器：在「设备与虚拟化」页操作"
echo "   - 每次接入都需单独确认，设备由来宾独占期间 Mac 上的程序无法使用它"
echo "卸载：rm -rf ${USB_ROOT}"
