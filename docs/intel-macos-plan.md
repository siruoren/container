# Intel Mac 移植计划

目标是在本机通过 `container` CLI 运行原生 `linux/amd64` 容器。基线机器为 Core i9-9980HK、macOS 15.7.4、Xcode 26.3，`kern.hv_support` 为 `1`。移植在 `intel-macos-support` 分支迭代。

## 里程碑

- [x] 用锁定的依赖编译 x86_64 CLI 和服务，验证 Xcode 26.3。
- [x] 在独立的数据目录启动服务，确认 macOS 15 的默认 NAT 路径。
- [x] 安装 Kata amd64 bzImage 和 amd64 vminit 文件系统。
- [x] 运行 `linux/amd64` Alpine，核对 `uname -m`、退出状态和 HTTP 端口转发。
- [x] 实测 BuildKit、exec、日志、统计、挂载和卷持久化。
- [x] 验证容器服务重启、出站 HTTP、镜像归档、copy/export/commit 及持久化 Linux 机器。
- [x] 按本机能力验证控制台的资源、诊断和生命周期操作。
- [x] 重构控制台的全部 13 个页面、容器详情和操作表单，增加响应式布局、明暗主题与浏览器回归测试。

## 已验证

- `swift build -j 8 --disable-automatic-resolution` 构建全部服务成功。
- `swift test -j 6 --disable-automatic-resolution --skip TestCLI --skip IntegrationTests` 运行 1187 项测试，其中 3 项自定义网络测试按 macOS 26 要求跳过。
- 使用隔离安装的 CLI 运行平台选择、端口范围、挂载、exec 和卷的 26 项集成测试，全部通过。
- `alpine:3.20` 返回 `x86_64`。从 Alpine Dockerfile 构建 amd64 镜像并运行，返回 `intel-build-ok`。
- `python:3.12-slim` 发布到 `127.0.0.1:18080`，主机获得 `HTTP 200` 和 `intel-container-http`。从浏览器控制台启动的第二个 HTTP 容器在 `127.0.0.1:18081` 返回 `container-http`。在隔离数据目录验证服务停止、重新启动后，已创建容器可通过 `start` 恢复并继续返回 `HTTP 200`。
- 来宾经默认 DNS 可访问外部 `http://example.com` 和 `https://example.com`；本机系统代理启用时的代理转发仍未在来宾内单独验证。
- 公网镜像归档 `alpine:local-archive` 可保存为 OCI tar 并重新加载运行；运行中的容器可完成 `copy` 双向文件复制、`export` 和 `commit`，提交后的镜像可重新启动。
- 控制台 GUI 使用 Vue 3、TypeScript、Lucide 和 xterm.js/node-pty，通过同源校验、一次性启动令牌和白名单动作访问 CLI。已实测容器、镜像、卷、集群、机器、构建器、统计、磁盘及 WebSocket 交互终端接口；PTY 在 Intel macOS 上输出 `x86_64`。
- 控制台容器详情提供 Info / Stats / Logs / Terminal / Files 五个页签；Files 支持目录浏览、上传（copy）与下载，容器操作区覆盖提交、复制、导出、信号和清理。容器创建表单支持环境变量、卷、tmpfs、标签、CPU、内存、工作目录、Entrypoint、只读和 init 选项。活动监视每 5 秒读取 `stats` 与 `system df`，构建、网络、集群、Pods、Services、机器、命令和设备页均接入对应 CLI 操作。
- Linux 机器可创建、通过 `machine run` 执行 `uname -m` 返回 `x86_64`、停止并删除；本地集群在无 CNI 模式下可创建并等待 API server 就绪，kubeconfig 可生成且 kubectl 能访问生成的集群。
- macOS 15 仅提供默认网络；自定义网络功能受运行时版本限制，控制台已做能力提示并阻止调用。

## 主线同步与控制台重构复验

- 在 `a907aab` 上重新构建，Swift 非集成测试记录为 137 个套件共 1199 项。构建使用系统卷的临时 `--scratch-path` 和锁定依赖。
- 控制台按工作台、资源管理、Kubernetes 和系统分组。资源列表支持筛选和快速跳转，容器详情独立展示，创建、导出、清理等操作使用按需打开的表单。
- Vue 类型检查、生产构建、2 项服务状态测试和 8 项 Chrome 测试通过。浏览器回归使用模拟 API，覆盖 360px 和 1366px 视口、导航、创建、容器详情、操作确认、网络能力和 Kubernetes 查询。
- 使用本机 CLI 确认 `system status` 返回 `unregistered` 且退出码为 1 时，控制台显示启动服务入口。运行中容器、PTY 和集群的实机记录来自此前验收，本轮未重跑这些集成场景。

## Linux 虚拟机控制台验收

- [创建和使用说明](../gui/README.md#创建-linux-虚拟机)覆盖 Alpine 3.22、Ubuntu 24.04 LTS、Debian 13 及自定义 rootfs。三个预设均已在 Intel Mac 上启动。Alpine 官方镜像的启动配置会调用缺失的 OpenRC，已为新建机器单独准备精简 `inittab`，实测系统日志不再出现该错误。
- 在隔离的 Alpine 测试机上通过 Chrome 打开普通用户和 Root 终端，分别核实主目录、非零 UID 和 UID 0。切换页签和手动刷新后保留原会话。文件页实测含空格和中文名称的二进制文件上传、取消覆盖、覆盖和下载，逐字节核对内容。
- 在单独创建的 Ubuntu 24.04 LTS 测试机中，普通用户登录 Bash，Root 可使用 `apt-get`。上传 2 MiB 文件，在重启前后分别下载，内容均与原文件逐字节一致。
- 实测保存启动配置后当前资源保持不变，确认重启后应用新的 CPU 和内存。通过浏览器复验重启、停止、启动和停机删除。终端和文件操作按本次启动的实例 ID 执行，避免访问时自动开机。更改主目录权限的命令已通过模拟测试，实机验收没有开放主目录共享。
- 监控按运行实例展示 CPU 和内存趋势，支持按采样时间查看读数。实测来宾根文件系统、宿主机镜像占用、网络、块设备 I/O、进程数和两类日志。历史保存在打开的监控页内。
- 控制台新建虚拟机时自动选择已安装的 Intel 内核。实测从完成页进入终端，`uname -r` 返回 `6.18.56-container-usb-hid`。虚拟机通过合成手柄验证 HIDRAW 与 evdev，设备接管确认界面使用模拟数据验证。实体 USB 设备独占和传输仍待单独验证。
- 从未缓存的 Alpine 模板创建时，实测显示配置核对、镜像准备、软件源验证、安装软件、保存模板、创建磁盘、启动及运行状态检查。浏览器测试覆盖后台运行、刷新后恢复进度、失败详情和返回修改，另用不可用的自定义镜像复验错误页。

## 软件源、sudo 与本地 DNS

- Alpine 3.22、Ubuntu 24.04 和 Debian 13 的预设模板按软件源分别缓存，内置 `sudo`。三种临时虚拟机均以非零 UID 执行 `sudo -n id -u` 得到 `0`。使用未预装 sudo 的 Ubuntu 模板另建测试机，在线补装后验证原实例不变。
- 在三种临时虚拟机中实测 CERNET 和 USTC 软件源、恢复发行版默认源及重启后的源状态。浏览器实测 Ubuntu 创建时选择 USTC、切换 CERNET 并恢复默认。验证候选配置前保留原文件，单测覆盖手动改源、索引失败和缺少 CA 的情况。
- 网络页提供本地 DNS 规则管理，区分容器的 `.test` 默认域和虚拟机专用的 `.machine` 后缀。直接查询运行时 `127.0.0.1:2053` 已核对虚拟机名称与当前 IP 一致。配置写入和授权由隔离夹具及模拟接口验证，未修改实际 Mac 解析规则或重启容器服务。

## USB 设备接入复验

- 本次实测宿主为 Intel x86_64、macOS 26.7.3、Xcode 26.5。启用 USB 的容器使用 `6.18.56-container-usb-hid` 内核，普通容器继续使用默认 Kata 内核。
- `intel-preview` 的浏览器终端实测返回 `x86_64`。`usb-test` 的 Linux VHCI 提供 8 个 USB 2.0 与 8 个 USB 3.x 端口，合成设备通过真实 `container exec` 通道完成枚举、配置和断开。macOS 端已验证通过 IOKit 枚举外接设备。实体设备独占授权和实际数据传输尚待人工确认后验证。
- GUI 增加接入、断开和运行容器时启用 USB 的操作，移除重复的 sysctl 原始值。13 项 Chrome 模拟接口测试通过。
- [构建与离线恢复](../gui/usb/README.md) 固定了配置、镜像和包版本。已从独立离线包解压并校验输入，在无网络安装模式下编译两个助手、执行自测并核对 `olddefconfig`。尚未重复完整编译验证内核二进制一致性。

## HID 驱动配置缺陷与修复

- USB 内核配置遗漏了 `CONFIG_HID_SUPPORT` 和 `CONFIG_INPUT_EVDEV`，导致设备能枚举却无法读取 HID 报告和输入事件。已修正锁定配置，并让 `kernel.sh` 在 `make olddefconfig` 后检查 HID 总开关、USB HID、HIDRAW、evdev 和手柄驱动，缺项即停止构建。
- `hid-test` 的 `/proc/config.gz` 解压后与锁定配置逐字节一致。通过真实 VHCI 接入合成 USB 手柄，验证驱动绑定、原始 HID 报告、解析后的输入事件及分离。未占用实体 USB 设备。参见 [HID 驱动与验证](../gui/usb/README.md#hid-驱动与验证)。

## Docker 工具直接操作原生资源

- Intel Mac、macOS 26.7.3 上实测 Docker CLI 29.10.2、Compose 5.8.1、Buildx 0.39.1。`container-intel` 使用 `native.sock`，普通请求调用 `container`，Buildx 的会话进入 Apple 构建器内的 BuildKit 0.34.1。已移除启动 DinD、代理端口和创建专用数据卷的代码。原有数据不自动迁移或删除。
- 实测从 Docker 拉取并运行 hello-world、原生创建后由 Docker 启动、原生停止后由 Docker 删除、前台进程返回退出码 7。Compose 双服务执行健康检查、按服务名访问 HTTP、动态端口、日志、exec 和重复启动，再用 `down -v` 清理。逐项核对了原生容器、网络和卷。
- Buildx 用本地 Dockerfile 和文件构建 scratch 镜像，`--load` 后两端读取的镜像摘要相同。[实机验收脚本](../tools/docker/acceptance.mjs) 和[兼容范围](../tools/docker/README.md)记录了复验方式及未覆盖的接口。

## 验收

使用独立数据目录执行 `container system start`，用 `container run --rm --platform linux/amd64 alpine uname -m` 验证来宾输出 `x86_64`。随后验证默认联网、主机访问容器发布端口，以及 `container system stop` 和再次启动。每个里程碑通过后更新此文件并提交变更。

控制台 GUI 位于 `gui/`，启动和访问方式见 `gui/README.md`。所有控制台 API 需要启动时生成的 `Authorization: Bearer <token>`，不要使用无令牌地址。
