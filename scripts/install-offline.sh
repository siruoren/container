#!/bin/bash
# container Intel Mac 离线安装脚本
#
# 用于安装随本脚本一同分发的完整离线包，目标机器全程无需联网：
#   1. 安装 release 构建的 container 安装器包到 /usr/local（需要管理员密码）
#   2. 启动 container 服务
#   3. 从本地 Kata 内核归档安装 amd64 Linux 内核
#   4. 导入离线的 vminit / builder / alpine 镜像（linux/amd64 OCI 归档）
#   5. 写入 ~/.config/container/config.toml，让系统镜像指向离线引用
#   6. 离线运行 alpine:3.22 验证安装
#
# 用法：./install-offline.sh
# 退出码非 0 表示安装失败。

set -euo pipefail

PKG_DIR="$(cd "$(dirname "$0")" && pwd)"
DEPS_DIR="${PKG_DIR}/deps"
PKG_FILE="${PKG_DIR}/container-installer-unsigned.pkg"
KERNEL_TARBALL="kata-static-4.3.1-amd64.tar.zst"
KERNEL_BINARY_PATH="opt/kata/share/kata-containers/vmlinuz-6.18.56-208-debug"
CONFIG_FILE="${HOME}/.config/container/config.toml"

fail() {
    echo "❌ $*" >&2
    exit 1
}

step() {
    echo ""
    echo "==> $*"
}

[ -f "${PKG_FILE}" ] || fail "找不到安装器包 ${PKG_FILE}，请解压完整 zip 后运行本脚本"
[ -d "${DEPS_DIR}" ] || fail "找不到依赖目录 ${DEPS_DIR}，请解压完整 zip 后运行本脚本"

step "检查运行环境"
[ "$(uname -m)" = "x86_64" ] || fail "本包仅支持 Intel（x86_64）Mac，当前架构：$(uname -m)"
MACOS_MAJOR="$(sw_vers -productVersion | cut -d. -f1)"
[ "${MACOS_MAJOR}" -ge 15 ] || fail "需要 macOS 15 或更高版本，当前：$(sw_vers -productVersion)"
[ "$(sysctl -n kern.hv_support)" = "1" ] || fail "此机器不支持硬件虚拟化（kern.hv_support != 1），无法运行 Linux 容器"

step "读取离线镜像引用"
# deps/offline-images.txt 由构建流水线生成，内容形如：
#   container-intel-vminit 0.60.1-multiarch.9
#   container-intel-builder 0.13.3-multiarch.1
if [ -f "${DEPS_DIR}/offline-images.txt" ]; then
    VINIT_NAME="$(awk '$1 ~ /vminit/ {print $1; exit}' "${DEPS_DIR}/offline-images.txt")"
    VINIT_TAG="$(awk '$1 ~ /vminit/ {print $2; exit}' "${DEPS_DIR}/offline-images.txt")"
    BUILDER_NAME="$(awk '$1 ~ /builder/ {print $1; exit}' "${DEPS_DIR}/offline-images.txt")"
    BUILDER_TAG="$(awk '$1 ~ /builder/ {print $2; exit}' "${DEPS_DIR}/offline-images.txt")"
fi
VINIT_NAME="${VINIT_NAME:-container-intel-vminit}"
VINIT_TAG="${VINIT_TAG:-0.60.1-multiarch.9}"
BUILDER_NAME="${BUILDER_NAME:-container-intel-builder}"
BUILDER_TAG="${BUILDER_TAG:-0.13.3-multiarch.1}"
echo "vminit  → ${VINIT_NAME}:${VINIT_TAG}"
echo "builder → ${BUILDER_NAME}:${BUILDER_TAG}"

step "1/6 安装 container（安装到 /usr/local，需要管理员密码）"
sudo installer -pkg "${PKG_FILE}" -target /
# 解压得到的文件可能带有隔离标记，移除后避免 Gatekeeper 限制
xattr -dr com.apple.quarantine /usr/local/bin/container /usr/local/libexec/container 2>/dev/null || true

if ! command -v container >/dev/null 2>&1; then
    export PATH="/usr/local/bin:${PATH}"
fi
command -v container >/dev/null 2>&1 || fail "container 命令安装失败"
container --version

step "2/6 启动 container 服务（首次启动无内核，选择跳过联网下载）"
# 用 "n" 应答内核下载提示；随后的内核从本地离线包安装。
echo n | container system start --timeout 120

step "3/6 从离线包安装 amd64 Linux 内核"
container system kernel set \
    --arch amd64 \
    --tar "${DEPS_DIR}/${KERNEL_TARBALL}" \
    --binary "${KERNEL_BINARY_PATH}"

step "4/6 导入离线镜像（vminit / builder / alpine）"
# 重复安装时镜像可能已导入；release 版 container image load 会拒绝覆盖系统镜像，
# 因此已存在时跳过。
load_if_missing() {
    local archive="$1"
    shift
    for ref in "$@"; do
        if container image inspect "${ref}" >/dev/null 2>&1; then
            echo "镜像 ${ref} 已存在，跳过导入 ${archive}"
            return
        fi
    done
    container image load -i "${DEPS_DIR}/${archive}"
}
load_if_missing "vminit.tar" "${VINIT_NAME}:${VINIT_TAG}"
load_if_missing "builder.tar" "${BUILDER_NAME}:${BUILDER_TAG}"
load_if_missing "alpine.tar" "alpine:3.22"

step "5/6 写入离线镜像配置（${CONFIG_FILE}）"
mkdir -p "$(dirname "${CONFIG_FILE}")"
if [ -f "${CONFIG_FILE}" ]; then
    if grep -Eq '^\s*\[(vminit|build)\]' "${CONFIG_FILE}"; then
        echo "⚠️  ${CONFIG_FILE} 已包含 [vminit] 或 [build] 配置，为避免覆盖用户配置，本次不修改。"
        echo "    如需使用离线镜像，请手动删除这两段并加入："
        echo "    [vminit]"
        echo "    image = \"${VINIT_NAME}:${VINIT_TAG}\""
        echo "    [build]"
        echo "    image = \"${BUILDER_NAME}:${BUILDER_TAG}\""
    else
        cat >> "${CONFIG_FILE}" <<EOF

[vminit]
image = "${VINIT_NAME}:${VINIT_TAG}"

[build]
image = "${BUILDER_NAME}:${BUILDER_TAG}"
EOF
        echo "已追加离线镜像配置。"
    fi
else
    cat > "${CONFIG_FILE}" <<EOF
[vminit]
image = "${VINIT_NAME}:${VINIT_TAG}"

[build]
image = "${BUILDER_NAME}:${BUILDER_TAG}"
EOF
    echo "已创建离线镜像配置。"
fi

step "6/6 重启服务并离线验证"
container system stop || true
container system start --timeout 120

RUN_OUTPUT="$(container run --rm --platform linux/amd64 alpine:3.22 uname -m)"
echo "alpine:3.22 uname -m → ${RUN_OUTPUT}"
[ "${RUN_OUTPUT}" = "x86_64" ] || fail "验证失败：容器架构不是 x86_64"

echo ""
echo "✅ 安装完成，可完全离线使用："
echo "   - 运行容器：container run --rm --platform linux/amd64 alpine:3.22 uname -m"
echo "   - 构建镜像：container builder start && container build -t demo ."
echo "   - 卸载：/usr/local/bin/uninstall-container.sh"
