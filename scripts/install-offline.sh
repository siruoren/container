#!/bin/bash
# container Intel Mac 离线安装脚本
#
# 用于安装随本脚本一同分发的完整离线包，目标机器全程无需联网：
#   1. 安装 release 构建的 container 安装器包到 /usr/local（需要管理员密码）
#   2. 写入占位镜像配置，启动 container 服务
#   3. 从本地 Kata 内核归档安装 amd64 Linux 内核
#   4. 以原始引用名导入离线的 vminit / builder / alpine 镜像（linux/amd64 OCI 归档）
#   5. 把 config.toml 指向已导入的原始引用，重启服务
#   6. 离线运行 alpine:3.22 验证安装
#
# 说明：release 版 `container image load` 会拒绝替换系统镜像（vminit/builder），
# 因此导入前先让配置指向占位引用，导入完成后再把配置指向镜像的真实引用。
#
# 用法：./install-offline.sh
# 退出码非 0 表示安装失败。
#
# 全量重装语义：除下列用户级配置外，所有组件与配置一律覆盖重装：
#   - 控制台固定令牌 console.token（已存在则保留，--session 传入时更新）
#   - 本次未选择镜像加速时保留已有 [registry] 配置（选择了则以本次为准）
#   - 用户自装的 CLI 插件目录（无 .container-intel-plugin 标记的跳过不覆盖）
#   - 用户的容器 / 镜像 / 存储卷数据与开机自启动设置
# 脚本托管的 [vminit]/[build] 镜像配置、离线镜像、Docker 工具链与 context、
# CLI 插件、Web 控制台及内核每次安装都会强制重装。

set -euo pipefail

PKG_DIR="$(cd "$(dirname "$0")" && pwd)"
DEPS_DIR="${PKG_DIR}/deps"
PKG_FILE="${PKG_DIR}/container-installer-unsigned.pkg"
KERNEL_TARBALL="kata-static-4.3.1-amd64.tar.zst"
KERNEL_BINARY_PATH="opt/kata/share/kata-containers/vmlinuz-6.18.56-208-debug"
CONFIG_FILE="${HOME}/.config/container/config.toml"
# 占位引用：仅用于绕开系统镜像导入保护，导入完成后会被替换为真实引用。
VINIT_GUARD='offline-guard-vminit:0.0.0-guard'
BUILDER_GUARD='offline-guard-builder:0.0.0-guard'

fail() {
    echo "❌ $*" >&2
    exit 1
}

MIRROR="${CONTAINER_REGISTRY_MIRROR:-}"
SESSION_VALUE="${CONTAINER_CONSOLE_SESSION:-}"
while [ $# -gt 0 ]; do
    case "$1" in
        --mirror)
            [ $# -ge 2 ] || fail "--mirror 需要参数，例如 --mirror docker.1ms.run,proxy.1panel.live"
            MIRROR="$2"
            shift 2
            ;;
        --session)
            [ $# -ge 2 ] || fail "--session 需要参数（任意字符串，留空则自动生成）"
            SESSION_VALUE="$2"
            shift 2
            ;;
        *)
            fail "未知参数：$1（支持 --mirror <域名，逗号分隔> 与 --session <值>）"
            ;;
    esac
done
# 允许用户粘贴 https:// 前缀或结尾斜杠，统一成裸域名；逗号分隔展开为数组
MIRROR="${MIRROR#https://}"
MIRROR="${MIRROR#http://}"
MIRROR="${MIRROR%/}"
MIRRORS=()
OLDIFS="$IFS"
IFS=','
for m in ${MIRROR}; do
    m="${m#https://}"; m="${m#http://}"; m="${m%/}"; m="${m# }"; m="${m% }"
    [ -n "$m" ] && MIRRORS+=("$m")
done
IFS="$OLDIFS"

# 常用 Docker Hub 镜像加速站，交互式多选；--mirror 仍可指定任意自定义域名
KNOWN_MIRRORS=(
    "docker.1ms.run"
    "proxy.1panel.live"
    "docker.1panel.live"
    "dockerhub.azk8s.cn"
    "hub-mirror.c.163.com"
)
if [ -t 0 ]; then
    echo ""
    echo "是否配置 Docker Hub 镜像加速（类似 Docker 的 registry-mirrors，支持多个，"
    echo "拉取时自动探测并使用第一个可连通的地址）？"
    i=1
    for m in "${KNOWN_MIRRORS[@]}"; do
        echo "  ${i}. ${m}"
        i=$((i + 1))
    done
    echo "  0. 跳过（直连 Docker Hub）"
    printf '请输入编号，多选用逗号分隔（如 1,3；all=全部；0=跳过）: '
    read -r choice || choice=0
    case "${choice}" in
        0|"")
            ;;
        all|ALL)
            for m in "${KNOWN_MIRRORS[@]}"; do MIRRORS+=("$m"); done
            ;;
        *)
            OLDIFS="$IFS"
            IFS=','
            for c in ${choice}; do
                c="${c# }"; c="${c% }"
                case "${c}" in
                    ''|*[!0-9]*)
                        echo "忽略非数字选项：${c}"
                        continue
                        ;;
                esac
                if [ "${c}" -ge 1 ] && [ "${c}" -le "${#KNOWN_MIRRORS[@]}" ]; then
                    MIRRORS+=("${KNOWN_MIRRORS[$((c - 1))]}")
                else
                    echo "忽略超出范围的选项：${c}"
                fi
            done
            IFS="$OLDIFS"
            ;;
    esac
fi
# 去重，保持顺序
if [ "${#MIRRORS[@]}" -gt 0 ]; then
    UNIQUE=()
    for m in "${MIRRORS[@]}"; do
        dup=""
        for u in "${UNIQUE[@]:-}"; do [ "$u" = "$m" ] && dup=1; done
        [ -z "$dup" ] && UNIQUE+=("$m")
    done
    MIRRORS=("${UNIQUE[@]}")
    echo "已选择的镜像加速（拉取时自动探测可用性）：${MIRRORS[*]}"
else
    echo "未配置镜像加速，直连 Docker Hub。"
fi

# 固定控制台访问令牌（session）：留空则每次启动自动随机生成。
# 任意输入统一归一化为 64 位十六进制（非十六进制输入取其 SHA-256），
# 使浏览器地址在重启后保持不变。
CONSOLE_TOKEN_FILE="${HOME}/.local/share/container-intel/console/console.token"
if [ -z "${SESSION_VALUE}" ] && [ -t 0 ]; then
    printf '设置固定控制台访问令牌（固定后重启地址不变，留空则每次自动生成）: '
    read -r SESSION_VALUE || SESSION_VALUE=""
fi
if [ -n "${SESSION_VALUE}" ]; then
    if [ "${#SESSION_VALUE}" -eq 64 ] && printf '%s' "${SESSION_VALUE}" | grep -Eq '^[0-9a-f]{64}$'; then
        SESSION_TOKEN="${SESSION_VALUE}"
    else
        # 非 64 位十六进制输入：取 SHA-256 归一化为合法令牌
        SESSION_TOKEN="$(printf '%s' "${SESSION_VALUE}" | shasum -a 256 | awk '{print $1}')"
    fi
    mkdir -p "$(dirname "${CONSOLE_TOKEN_FILE}")"
    printf '%s\n' "${SESSION_TOKEN}" > "${CONSOLE_TOKEN_FILE}"
    chmod 600 "${CONSOLE_TOKEN_FILE}"
    echo "已固定控制台访问令牌：${SESSION_TOKEN}"
else
    if [ -f "${CONSOLE_TOKEN_FILE}" ]; then
        echo "检测到已有的固定令牌，保留不变（恢复随机地址请删除 ${CONSOLE_TOKEN_FILE}）。"
    else
        # 首次安装：生成随机令牌并落盘为固定令牌，之后重启地址保持不变
        SESSION_TOKEN="$(hexdump -n 32 -v -e '1/1 "%02x"' /dev/urandom)"
        mkdir -p "$(dirname "${CONSOLE_TOKEN_FILE}")"
        printf '%s\n' "${SESSION_TOKEN}" > "${CONSOLE_TOKEN_FILE}"
        chmod 600 "${CONSOLE_TOKEN_FILE}"
        echo "已生成随机固定令牌并落盘（重启后地址保持不变）：${SESSION_TOKEN}"
    fi
fi

# 交互确认（USB 组件已拆分为独立脚本 install-usb.sh，不在此安装）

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
#   vminit ghcr.io/soylent-io/containerization/vminit 0.60.1-multiarch.9
#   builder ghcr.io/soylent-io/container-builder-shim/builder 0.13.3-multiarch.1
if [ -f "${DEPS_DIR}/offline-images.txt" ]; then
    VINIT_REF="$(awk '$1 == "vminit" {print $2; exit}' "${DEPS_DIR}/offline-images.txt")"
    VINIT_TAG="$(awk '$1 == "vminit" {print $3; exit}' "${DEPS_DIR}/offline-images.txt")"
    BUILDER_REF="$(awk '$1 == "builder" {print $2; exit}' "${DEPS_DIR}/offline-images.txt")"
    BUILDER_TAG="$(awk '$1 == "builder" {print $3; exit}' "${DEPS_DIR}/offline-images.txt")"
fi
VINIT_REF="${VINIT_REF:-ghcr.io/soylent-io/containerization/vminit}"
VINIT_TAG="${VINIT_TAG:-0.60.1-multiarch.9}"
BUILDER_REF="${BUILDER_REF:-ghcr.io/soylent-io/container-builder-shim/builder}"
BUILDER_TAG="${BUILDER_TAG:-0.13.3-multiarch.1}"
echo "vminit  → ${VINIT_REF}:${VINIT_TAG}"
echo "builder → ${BUILDER_REF}:${BUILDER_TAG}"

step "0/8 停止运行中的 container 服务（全量重装准备）"
container system stop >/dev/null 2>&1 || true

step "1/8 安装 container（安装到 /usr/local，需要管理员密码）"
sudo installer -pkg "${PKG_FILE}" -target /
# 解压得到的文件可能带有隔离标记，移除后避免 Gatekeeper 限制
xattr -dr com.apple.quarantine /usr/local/bin/container /usr/local/libexec/container 2>/dev/null || true

if ! command -v container >/dev/null 2>&1; then
    export PATH="/usr/local/bin:${PATH}"
fi
command -v container >/dev/null 2>&1 || fail "container 命令安装失败"
container --version

mkdir -p "$(dirname "${CONFIG_FILE}")"
VINIT_IMAGE="${VINIT_REF}:${VINIT_TAG}"
BUILDER_IMAGE="${BUILDER_REF}:${BUILDER_TAG}"

step "2/8 重置镜像配置并启动 container 服务"
# [vminit]/[build] 由本脚本托管：每次安装先移除旧段再写入占位引用，
# 保证第 4 步的离线镜像强制重新导入；文件中的其他段（用户自定义配置、
# [registry] 等）保持不动。
if [ -f "${CONFIG_FILE}" ]; then
    TMP_CONFIG="$(mktemp)"
    awk '
        /^[ \t]*\[vminit\]/ || /^[ \t]*\[build\]/ { skip = 1; next }
        skip && /^[ \t]*\[/ { skip = 0 }
        skip { next }
        { print }
    ' "${CONFIG_FILE}" > "${TMP_CONFIG}"
    if ! cmp -s "${CONFIG_FILE}" "${TMP_CONFIG}"; then
        echo "已移除旧的 [vminit]/[build] 配置，重新写入占位引用。"
    fi
    cat "${TMP_CONFIG}" > "${CONFIG_FILE}"
    rm -f "${TMP_CONFIG}"
fi
cat >> "${CONFIG_FILE}" <<EOF

[vminit]
image = "${VINIT_GUARD}"

[build]
image = "${BUILDER_GUARD}"
EOF
echo "已写入占位镜像配置。"

# 首次启动无内核，用 "n" 应答联网下载提示；随后内核从本地离线包安装。
echo n | container system start --timeout 120

step "3/8 从离线包安装 amd64 Linux 内核"
# --force 允许重跑覆盖上次安装留下的内核
container system kernel set --force \
    --arch amd64 \
    --tar "${DEPS_DIR}/${KERNEL_TARBALL}" \
    --binary "${KERNEL_BINARY_PATH}"

step "4/8 强制重新导入离线镜像（vminit / builder / alpine）"
# 全量重装：先删除全部候选引用（忽略不存在的），再无条件导入覆盖。
load_image() {
    local archive="$1"
    shift
    local ref
    for ref in "$@"; do
        container image rm "${ref}" >/dev/null 2>&1 || true
    done
    if ! container image load -i "${DEPS_DIR}/${archive}"; then
        for ref in "$@"; do
            if container image inspect "${ref}" >/dev/null 2>&1; then
                echo "⚠️  导入 ${archive} 报错但镜像已存在，继续：${ref}"
                return 0
            fi
        done
        fail "导入 ${archive} 失败"
    fi
}
load_image "vminit.tar" "${VINIT_IMAGE}"
load_image "builder.tar" "${BUILDER_IMAGE}"
load_image "alpine.tar" "alpine:3.22" "docker.io/library/alpine:3.22"

step "5/8 安装 Docker 工具链与插件（docker CLI / compose / buildx / ps）"
# 与 tools/docker/install-client.sh 同款布局：官方客户端装在用户目录的
# 独立 DOCKER_CONFIG 树里，不污染用户已有的 Docker 配置。
DOCKER_CLIENT="${HOME}/.local/share/container-intel/docker/client"
mkdir -p "${DOCKER_CLIENT}/bin" "${DOCKER_CLIENT}/libexec" "${DOCKER_CLIENT}/cli-plugins"
install -m 700 "${DEPS_DIR}/docker/docker" "${DOCKER_CLIENT}/libexec/docker"
install -m 700 "${DEPS_DIR}/docker/docker-compose" "${DOCKER_CLIENT}/cli-plugins/docker-compose"
install -m 700 "${DEPS_DIR}/docker/docker-buildx" "${DOCKER_CLIENT}/cli-plugins/docker-buildx"
cat > "${DOCKER_CLIENT}/bin/docker" <<'WRAPPER'
#!/bin/sh
set -eu
DOCKER_CONFIG=$(CDPATH='' cd -P -- "$(/usr/bin/dirname "$0")/.." && pwd -P)
export DOCKER_CONFIG PATH="$DOCKER_CONFIG/bin:$PATH"
case "${0##*/}" in
    docker-compose) exec "$DOCKER_CONFIG/cli-plugins/docker-compose" "$@" ;;
    *) exec "$DOCKER_CONFIG/libexec/docker" "$@" ;;
esac
WRAPPER
cp "${DOCKER_CLIENT}/bin/docker" "${DOCKER_CLIENT}/bin/docker-compose"
chmod 700 "${DOCKER_CLIENT}/bin/docker" "${DOCKER_CLIENT}/bin/docker-compose"
# 预创建 container-intel docker context（endpoint 与 tools/docker/engine.mjs
# 一致），未启动控制台时 docker/compose/buildx 也能直接使用；引擎启动时会
# 按 host 校验并保持一致。全量重装：先删除旧 context 再重建（其他 context 不动）。
if "${DOCKER_CLIENT}/bin/docker" context inspect container-intel >/dev/null 2>&1; then
    "${DOCKER_CLIENT}/bin/docker" context rm -f container-intel >/dev/null 2>&1 || true
    echo "已移除旧的 docker context: container-intel（将重建）。"
fi
"${DOCKER_CLIENT}/bin/docker" context create container-intel \
    --description "Apple container on macOS" \
    --docker "host=unix://${HOME}/.local/share/container-intel/docker/native.sock" \
    && echo "已创建 docker context: container-intel"
"${DOCKER_CLIENT}/bin/docker" --version
"${DOCKER_CLIENT}/bin/docker" compose version
"${DOCKER_CLIENT}/bin/docker" buildx version

# 注册 container CLI 插件：container compose / buildx / docker / ps
PLUGINS_DIR="/usr/local/libexec/container-plugins"
install_plugin() {
    local command="$1" name="$2" shim="$3"
    local dir="${PLUGINS_DIR}/${command}"
    if [ -e "${dir}" ] && [ ! -f "${dir}/.container-intel-plugin" ]; then
        echo "⚠️  已存在非本包安装的插件目录，跳过：${dir}"
        return
    fi
    sudo mkdir -p "${dir}/bin"
    sudo touch "${dir}/.container-intel-plugin"
    sudo install -m 755 "${shim}" "${dir}/bin/${command}"
    printf 'abstract = "Run %s"\nauthor = "Container Intel"\nversion = 0.1\n' "${name}" \
        | sudo tee "${dir}/config.toml" >/dev/null
}
PS_SHIM="$(mktemp)"
cat > "${PS_SHIM}" <<'EOF'
#!/bin/sh
# container ps：原生容器列表（container ls 的别名）
exec /usr/local/bin/container ls "$@"
EOF
install_plugin "compose" "Docker Compose with the container-intel context" "${DEPS_DIR}/docker/container-plugin.sh"
install_plugin "buildx" "Docker Buildx with the container-intel context" "${DEPS_DIR}/docker/container-plugin.sh"
install_plugin "docker" "Docker CLI with the container-intel context" "${DEPS_DIR}/docker/container-plugin.sh"
install_plugin "ps" "List containers (alias of container ls)" "${PS_SHIM}"
rm -f "${PS_SHIM}"
echo "注意：docker/compose/buildx 需要 Docker API 引擎，由本机控制台提供，"
echo "运行 container-console 启动控制台后即可使用 docker --context container-intel、container compose 等命令。"

step "6/8 安装 Web 控制台（内置 Node 运行时，资源监控等页面离线可用）"
CONSOLE_ROOT="${HOME}/.local/share/container-intel/console"
if [ -f "${DEPS_DIR}/console/node-darwin-x64.tar.gz" ] && [ -f "${DEPS_DIR}/console/app.tar.gz" ]; then
    # 全量重装：先停止运行中的控制台进程（console.token 等用户配置保留）
    if [ -f "${CONSOLE_ROOT}/console.pid" ]; then
        OLD_PID="$(cat "${CONSOLE_ROOT}/console.pid" 2>/dev/null || true)"
        if [ -n "${OLD_PID}" ] && kill -0 "${OLD_PID}" 2>/dev/null; then
            kill "${OLD_PID}" 2>/dev/null || true
            echo "已停止运行中的控制台（PID ${OLD_PID}）"
        fi
        rm -f "${CONSOLE_ROOT}/console.pid"
    fi
    pkill -f "${CONSOLE_ROOT}/app/gui/server.mjs" 2>/dev/null || true
    rm -rf "${CONSOLE_ROOT}/node" "${CONSOLE_ROOT}/app"
    mkdir -p "${CONSOLE_ROOT}/node" "${CONSOLE_ROOT}/app"
    tar -xzf "${DEPS_DIR}/console/node-darwin-x64.tar.gz" -C "${CONSOLE_ROOT}/node" --strip-components 1
    tar -xzf "${DEPS_DIR}/console/app.tar.gz" -C "${CONSOLE_ROOT}/app"
    "${CONSOLE_ROOT}/node/bin/node" --version
    sudo tee /usr/local/bin/container-console >/dev/null <<'LAUNCHER'
#!/bin/sh
# 启动/停止 container Web 控制台（仅监听 127.0.0.1，地址中包含访问令牌，请勿转发）
# 用法：container-console            前台启动并自动打开浏览器
#       container-console up         后台启动并自动打开浏览器
#       container-console down       停止后台控制台
#       container-console info       打印当前控制台的完整访问地址
CONSOLE_ROOT="${HOME}/.local/share/container-intel/console"
SERVER="${CONSOLE_ROOT}/app/gui/server.mjs"
PID_FILE="${CONSOLE_ROOT}/console.pid"
URL_FILE="${CONSOLE_ROOT}/console.url"
LOG_FILE="${HOME}/Library/Logs/container-console.log"

export CONTAINER_CONSOLE_LAUNCH=1
export PATH="${CONSOLE_ROOT}/node/bin:/usr/local/bin:${PATH}"

case "$1" in
  up)
    if [ -f "${PID_FILE}" ] && kill -0 "$(cat "${PID_FILE}")" 2>/dev/null; then
      echo "控制台已在后台运行（PID $(cat "${PID_FILE}")）"
      [ -f "${URL_FILE}" ] && echo "控制台地址：$(cat "${URL_FILE}")"
      exit 0
    fi
    START_TS="$(date +%s)"
    nohup node "${SERVER}" >>"${LOG_FILE}" 2>&1 &
    echo $! >"${PID_FILE}"
    # 等待服务写入本次启动的访问地址（最多 10 秒）
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      sleep 1
      if [ -f "${URL_FILE}" ] && [ "$(stat -f %m "${URL_FILE}")" -ge "${START_TS}" ]; then
        break
      fi
    done
    if kill -0 "$(cat "${PID_FILE}")" 2>/dev/null; then
      echo "控制台已后台启动（PID $(cat "${PID_FILE}")），日志：${LOG_FILE}"
      if [ -f "${URL_FILE}" ]; then
        echo "控制台地址：$(cat "${URL_FILE}")"
      else
        echo "访问地址尚未生成，稍后可用 container-console info 查看。"
      fi
    else
      rm -f "${PID_FILE}"
      echo "控制台启动失败，请查看 ${LOG_FILE}"
      exit 1
    fi
    ;;
  info)
    # 纯状态查询：只读取 PID 文件、地址文件与端口，不执行任何服务操作
    RUNNING=no
    if [ -f "${PID_FILE}" ]; then
      PID="$(cat "${PID_FILE}")"
      if kill -0 "${PID}" 2>/dev/null; then
        RUNNING=yes
        echo "控制台状态：运行中（PID ${PID}）"
      fi
    fi
    if [ "${RUNNING}" != yes ]; then
      if command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 4173 >/dev/null 2>&1; then
        echo "控制台状态：端口 4173 有服务在监听（非本启动器管理）"
      else
        echo "控制台状态：未运行"
      fi
    fi
    if [ -f "${URL_FILE}" ]; then
      echo "访问地址：$(cat "${URL_FILE}")"
    fi
    echo "日志文件：${LOG_FILE}"
    echo "PID 文件：${PID_FILE}"
    ;;
  down)
    if [ -f "${PID_FILE}" ]; then
      PID="$(cat "${PID_FILE}")"
      if kill -0 "${PID}" 2>/dev/null; then
        kill "${PID}"
        echo "控制台已停止（PID ${PID}）"
      else
        echo "控制台未在运行，清理残留 PID 文件"
      fi
      rm -f "${PID_FILE}"
    elif pkill -f "node ${SERVER}" 2>/dev/null; then
      echo "已停止控制台进程"
    else
      echo "控制台未在运行"
    fi
    ;;
  *)
    exec node "${SERVER}" "$@"
    ;;
esac
LAUNCHER
    sudo chmod 755 /usr/local/bin/container-console
    echo "控制台已安装：运行 container-console 后，用浏览器打开终端输出的完整地址。"
else
    echo "⚠️  本包未包含控制台（deps/console 缺失），跳过。"
fi

step "7/8 把配置指向已导入的镜像并重启服务"
if [ -f "${CONFIG_FILE}" ] && grep -Eq "image\s*=\s*\"(${VINIT_GUARD}|${BUILDER_GUARD})\"" "${CONFIG_FILE}"; then
    sed -i '' \
        -e "s|image = \"${VINIT_GUARD}\"|image = \"${VINIT_IMAGE}\"|" \
        -e "s|image = \"${BUILDER_GUARD}\"|image = \"${BUILDER_IMAGE}\"|" \
        "${CONFIG_FILE}"
    echo "已更新 $(basename "${CONFIG_FILE}")："
    grep -A1 '^\[vminit\]' "${CONFIG_FILE}"
    grep -A1 '^\[build\]' "${CONFIG_FILE}"
fi

if [ "${#MIRRORS[@]}" -gt 0 ]; then
    # 本次安装选择了镜像加速：移除脚本托管的旧 [registry] 段，以本次选择为准。
    TMP_CONFIG="$(mktemp)"
    awk '
        /^[ \t]*\[registry\]/ { skip = 1; next }
        skip && /^[ \t]*\[/ { skip = 0 }
        skip { next }
        { print }
    ' "${CONFIG_FILE}" > "${TMP_CONFIG}"
    cat "${TMP_CONFIG}" > "${CONFIG_FILE}"
    rm -f "${TMP_CONFIG}"
    TOML_LIST=""
    for m in "${MIRRORS[@]}"; do
        [ -n "${TOML_LIST}" ] && TOML_LIST+=", "
        TOML_LIST+="\"${m}\""
    done
    cat >> "${CONFIG_FILE}" <<EOF

[registry]
mirrors = [${TOML_LIST}]
EOF
    echo "已配置镜像加速：docker.io 拉取时自动探测并使用第一个可连通的地址。"
elif grep -Eq '^\s*\[registry\]' "${CONFIG_FILE}" 2>/dev/null; then
    echo "本次未选择镜像加速，保留已有的 [registry] 配置。"
fi

container system stop || true
container system start --timeout 120

step "8/8 离线验证"
RUN_OUTPUT="$(container run --rm --platform linux/amd64 alpine:3.22 uname -m)"
echo "alpine:3.22 uname -m → ${RUN_OUTPUT}"
[ "${RUN_OUTPUT}" = "x86_64" ] || fail "验证失败：容器架构不是 x86_64"

echo ""
echo "✅ 安装完成，可完全离线使用："
echo "   - 运行容器：container run --rm --platform linux/amd64 alpine:3.22 uname -m"
echo "   - 查看容器：container ps 或 container ls"
echo "   - 构建镜像：container builder start && container build -t demo ."
echo "   - Web 控制台：container-console（软件面板可查看已装组件图标与状态）"
echo "   - 编排服务：启动控制台后使用 container compose / docker --context container-intel compose up -d"
echo "   - 卸载：/usr/local/bin/uninstall-container.sh"
