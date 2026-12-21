# Intel USB 内核构建与恢复

在已安装并启动 Intel 版 `container` 的 Mac 上，从仓库根目录运行下列命令。宿主机需要 Xcode 命令行工具、Node.js 和 npm。默认输出目录为 `~/.local/share/container-intel/usb`。可以单独设置 `CONTAINER_USB_ROOT`，启动 GUI 时需沿用同一目录。

## 已验证的环境

| 组件 | 版本或文件 |
| --- | --- |
| 宿主 | Intel x86_64，macOS 26.7.3 (25G342)，Xcode 26.5 (17F42)，Apple Clang 21.0.0 |
| GUI | Node.js 26.1.0，npm 11.13.0，依赖版本见 `gui/package-lock.json` |
| 默认来宾 | Kata 4.3.1 的 Linux 6.18.56，原始配置为 `lock/kata-amd64.config` |
| vminit | `ghcr.io/soylent-io/containerization/vminit:0.60.1-multiarch.9`，amd64 清单 `sha256:1ebe96e6610f9146d8d3f4e9bf88f7db988b2546053642d3550362aec7f467c1` |
| 构建镜像 | Alpine 3.22.8，amd64 清单 `sha256:9db2934886712d877c932e07249c75a59e6ca27adfbccc05261987a17bef2d63` |
| 工具链 | GCC 14.2.0、GNU ld 2.44、GNU Make 4.4.1。完整 APK 版本与校验值见 `lock/packages.sha256` |
| USB 来宾 | Linux 6.18.56-container-usb，实测配置为 `lock/linux-amd64.config`，内建 `USBIP_CORE`、`USBIP_VHCI_HCD` 和串口驱动 |

`lock/artifacts.sha256` 记录首次验收的源码、镜像归档、基础内核、USB 内核和两端助手。OCI 归档文件本身的摘要会受打包方式影响，构建脚本检查其中的 amd64 清单摘要。`kernel.sh` 固定源目录、内核构建主机名、用户、版本号和时间戳。已核对 `olddefconfig` 和运行中 `/proc/config.gz` 解压后的文件完全一致。尚未验证第二次完整编译的 `bzImage` 是否逐字节一致。

## 干净构建

```bash
# 使用隔离安装时指定实际 CLI，使用 PATH 中的 container 时省略此行。
export CONTAINER_CLI="$HOME/.local/share/container-intel/install/bin/container"
export CONTAINER_USB_ROOT="$HOME/.local/share/container-intel/usb"
REBUILD_KERNEL=1 npm --prefix gui run build:usb
```

脚本在 macOS 上核验源码和全部 APK，按需下载缺失文件。Linux 端仅从锁定的软件包集合安装，使用 Alpine 自带的签名校验，不依赖可变的最新软件索引。第一次构建需要数 GiB 磁盘空间和一段编译时间，默认使用 6 核与 8 GiB 来宾内存，`USB_BUILD_CPUS` 可调整核数。若已有内核且未指定 `REBUILD_KERNEL=1`，只重建两个助手。已连接 USB 设备时先断开，再替换产物。

## 离线恢复

本地离线包名为 `container-usb-amd64-6.18.56.tar`。在保留了首轮验收产物和两个 OCI 归档的构建机上，`sh gui/usb/archive.sh` 按清单复核并打包到 `CONTAINER_USB_ROOT` 的上一级目录，拒绝覆盖已有备份。在新的空目录解包，它包含编译输入、已验证的构建产物及 `recipe/` 下的构建脚本和源码。归档独立保存在系统卷，Git 只跟踪源码、配置、校验清单和说明。使用前检查归档旁的 SHA-256 文件，避免覆盖现有环境。

```bash
base="$HOME/.local/share/container-intel"
archive=container-usb-amd64-6.18.56.tar
(cd "$base" && shasum -a 256 -c "$archive.sha256")
export CONTAINER_USB_ROOT="$(mktemp -d "$base/usb-restore-XXXXXXXX")"
tar -xf "$base/$archive" -C "$CONTAINER_USB_ROOT"
(cd "$CONTAINER_USB_ROOT" && shasum -a 256 -c recipe/lock/artifacts.sha256)
(cd "$CONTAINER_USB_ROOT/main/x86_64" && shasum -a 256 -c ../../recipe/lock/packages.sha256)
```

新安装需要可运行的 `container` 及其本机插件。若尚未安装默认内核，在新环境执行 `container system kernel set --arch amd64 --binary "$CONTAINER_USB_ROOT/kata-bzImage"`。已有默认内核的环境可直接保留。若本地镜像缺失，在可用的服务内导入打包的 OCI 文件。

```bash
export CONTAINER_CLI="$base/install/bin/container"
"$CONTAINER_CLI" image load --input "$CONTAINER_USB_ROOT/vminit-amd64.oci.tar"
"$CONTAINER_CLI" image load --input "$CONTAINER_USB_ROOT/alpine-amd64.oci.tar"
OFFLINE=1 VERIFY_ONLY=1 sh "$CONTAINER_USB_ROOT/recipe/build.sh"
OFFLINE=1 REBUILD_KERNEL=1 sh "$CONTAINER_USB_ROOT/recipe/build.sh"
```

`VERIFY_ONLY=1` 编译和测试两个助手，验证源码和 Kconfig，不重编内核、不覆盖产物。完整重建后，可运行 `shasum -a 256 "$CONTAINER_USB_ROOT/bzImage"` 对照原始摘要。保留离线包可避免镜像标签漂移、旧 APK 下架或网络不可用带来的影响。归档不含 Mac 系统、Xcode、Node.js 或已安装的 `container` 运行时。

## 不占用实体 USB 设备的验证

从 GUI 创建启用了 USB 的 Alpine 容器，取名 `usb-test`，命令可填 `sleep 86400`。在仓库根目录执行以下检查。

```bash
"$CONTAINER_CLI" exec usb-test /run/container-usb/usb-guest --probe
"$CONTAINER_CLI" exec usb-test sh -c 'zcat /proc/config.gz' | cmp - gui/usb/lock/linux-amd64.config
TEST_USB_CONTAINER=usb-test node --test gui/tests/usb-bridge.test.mjs
```

测试通过非 TTY 的 `exec` 通道向真实的来宾 VHCI 控制器发送合成 USB 设备描述符，核对配置、VID/PID 和断开后的状态。真实设备的管理员授权、驱动占用、控制和数据传输需要另外实测。不要在其他任务仍在使用设备时强行接管。
