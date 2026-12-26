# Container for Intel Mac

在 Intel Mac 上原生运行和构建 `linux/amd64` 容器，在浏览器里管理容器和 Linux 虚拟机，也可以直接用 Docker Compose 启动开发项目。

这是基于 [Apple Container](https://github.com/apple/container) 的社区增强分支 [`intel-macos-support`](https://github.com/QiuChenly/container/tree/intel-macos-support)。项目沿用 Apple 的 [Containerization](https://github.com/apple/containerization) 和 `Virtualization.framework`，针对 Intel x86_64 适配了 Linux 内核、来宾初始化程序和 BuildKit 构建器。

**`container` 命令行、Web 控制台和连接到 `container-intel` 的 Docker 工具共用同一套原生资源。** 用 Compose 启动的服务可以在 `container list -a` 中看到，也能在控制台打开终端、查看日志或停止。无需另行运行 Docker Desktop 或 `dockerd`。

[构建与安装](./BUILDING.md#intel-mac-分支) · [控制台使用指南](./gui/README.md) · [Docker 工具链](./tools/docker/README.md) · [USB/HID 内核](./gui/usb/README.md) · [实机验证记录](./docs/intel-macos-plan.md)

![本机控制台的 Docker 工作区，Compose 示例项目中的 client 和 web 两个服务均在运行](./docs/assets/intel/compose-project.png)

## 分支增强一览

| 功能 | 可以做什么 |
| --- | --- |
| Intel Mac 原生运行 | 使用硬件虚拟化运行 amd64 Linux 容器，从 Dockerfile 构建 amd64 镜像 |
| 中文 Web 控制台 | 管理本机容器服务、镜像、存储卷、网络、构建器和虚拟机 |
| Docker 工具链 | 使用官方 Docker CLI、Compose 和 Buildx 操作 Apple Container 资源 |
| 可视化容器管理 | 搜索镜像，配置端口、挂载和环境变量，进入终端、传输文件、查看日志 |
| Linux 虚拟机 | 从三种发行版预设或自定义 rootfs 创建持久化开发环境，查看创建进度和失败原因 |
| 软件源与 sudo | 根据地区推荐镜像站，创建时自动配置，运行中可切换、恢复默认源或补装 sudo |
| USB 与 HID | 将选定的外接设备连接到容器或虚拟机，提供内核构建和离线恢复工具，当前为实验功能 |
| 网络与本地 DNS | 管理自定义网络和域名，通过 `web.test`、`dev.machine` 等名称访问服务 |
| 资源监控 | 查看 CPU 和内存趋势、磁盘占用、网络流量、块设备读写及进程数 |
| Kubernetes 与开发工具 | 管理本地集群和构建器，按命名空间查看 Pod、日志和 Service，检查运行时状态 |
| 软件面板 | 图标卡片查看已装组件（CLI、内核、Docker 工具链、插件等）状态，配置镜像加速和开机自启动 |
| Registry 镜像加速 | 为 Docker Hub 配置多个镜像站，拉取时自动探测并选用第一个可连通地址，全部不可达时直连 |
| 开机自启动 | 控制台一键开关，登录时自动启动 container 服务（用户级 LaunchAgent） |
| 离线安装包 | GitHub Actions 全自动构建并发布 500MB 分卷，下载合并解压后一键安装，目标机无需网络和 Homebrew |

## 快速开始

### 0. 使用离线安装包（推荐，免编译）

GitHub Actions 在 `macos-15-intel` 上构建全部产物并发布到 [Releases](https://github.com/siruoren/container/releases) 的预发布版本，附件为 500MB 分卷（`.zip` + `.z01/.z02…`），支持分别下载：

```bash
# 全部分卷下载到同一目录后合并解压
zip -s 0 container-intel-offline-<版本>.zip --out full.zip
unzip full.zip
cd container-intel-offline-<版本>
./install-offline.sh --mirror docker.1ms.run,proxy.1panel.live   # 可选：配置镜像加速
# USB/HID 增强组件为独立分发：下载正式 release 中的 usb-runtime-<sha>.tar.gz 后
# tar -xzf usb-runtime-<sha>.tar.gz && sh install-usb.sh   # 实验功能，可选安装
```

安装脚本将以下内容全部离线安装（共 9 步，可重复运行续装）：`container` 运行时与插件（`container ps` 等）、amd64 Linux 内核、vminit / builder / alpine 离线镜像、官方 Docker CLI / Compose / Buildx、内置 Node 24 的 Web 控制台及 `container-console` 启动器。卸载请运行 `/usr/local/bin/uninstall-container.sh`。

### 1. 在 Intel Mac 上构建运行时

需要支持硬件虚拟化的 Intel Mac、Xcode 及其命令行工具。`uname -m` 应返回 `x86_64`，`sysctl -n kern.hv_support` 应返回 `1`。首次构建和启动需要联网下载依赖、内核及镜像，请预留数 GiB 可用空间。

```bash
git clone --branch intel-macos-support https://github.com/QiuChenly/container.git
cd container
```

按 [Intel Mac 构建说明](./BUILDING.md#intel-mac-分支) 将运行时安装到用户目录并启动服务。保留该终端中的环境变量，在仓库根目录执行以下命令验证来宾架构。

```bash
container system status
container run --rm --platform linux/amd64 alpine:3.22 uname -m
```

看到 `x86_64` 即说明 amd64 容器已成功运行。Apple 官方发布的安装包面向 Apple 芯片机型，Intel 用户请使用本分支源码构建。

### 2. 启动本机控制台

离线包安装后直接运行 `container-console` 启动并自动打开浏览器；`container-console up` 后台启动（同样自动打开浏览器，日志在 `~/Library/Logs/container-console.log`），`container-console down` 停止后台服务，`container-console info` 打印完整访问地址。安装时可通过交互提示或 `--session <值>` 设置固定访问令牌（落盘 `console.token`）；未设置时首次安装自动生成随机令牌并落盘，重启后地址不变，删除该文件可恢复每次随机地址。

从源码构建时推荐使用 Node.js 24。首次使用时安装依赖并构建前端。

```bash
npm --prefix gui ci
npm --prefix gui run build
npm --prefix gui start
```

在浏览器中打开终端输出的完整地址。控制台只监听本机 `127.0.0.1`，默认端口为 `4173`。地址中包含访问令牌，请勿转发。重启控制台后需使用新地址。

「运行概览」会显示宿主机架构、运行中容器数量、本地镜像和存储卷。点击资源卡片可进入对应列表。

![运行概览中的 Intel Mac 环境和本地资源统计](./docs/assets/intel/overview.png)

首次体验可以从「容器 → 更多操作 → 运行 HTTP 示例」启动一个本地 Web 服务，点击「打开网页」验证端口映射。停止示例后会自动删除该容器。

### 3. 接入 Docker 工具链（可选）

按 [Docker 安装说明](./tools/docker/README.md#安装和启动) 安装官方客户端和插件，启动本机 Docker API 服务。以下示例显式指定 `container-intel`，保留 Mac 上其他 Docker 客户端的默认上下文。

```bash
docker --context container-intel ps -a
container list -a
```

在包含 `compose.yaml` 的项目目录中运行以下命令。使用 Compose 默认项目网络需要 macOS 26 或更高版本。

```bash
docker --context container-intel compose up -d
docker --context container-intel compose ps
docker --context container-intel compose logs
```

打开「工作台 → Docker」即可按项目查看服务和运行状态。项目使用完毕后，执行 `docker --context container-intel compose down` 停止并移除项目容器和网络。具名卷默认保留。

## 容器与镜像管理

- **创建容器时**，可以搜索本地镜像或输入远程镜像地址，选择 CPU、内存和平台，按需设置启动命令、Entrypoint、环境变量及标签。
- **端口映射**支持逐行配置 TCP 或 UDP，默认仅允许本机访问。**存储挂载**可选 Mac 目录、具名卷、匿名卷或 `tmpfs`。
- **容器详情页**可以查看配置、打开交互终端、筛选日志、浏览目录及上传下载文件。删除和清理操作需要确认。
- **中文界面**支持深浅色主题、窄屏布局、键盘选择和后台刷新。按 `⌘ K` 或 `Ctrl K` 可搜索页面、容器、镜像和存储卷。

<img src="./docs/assets/intel/create-container.png" width="640" alt="深色主题的新建容器窗口，将本机 8080 端口映射到 BusyBox 容器的 TCP 80 端口">

### Docker CLI、Compose 与 Buildx

本机 Unix socket 提供部分 Docker Engine API，资源操作直接调用原生 `container`。Docker 工作区可查看连接信息、客户端和插件版本。断开 API 会中断相关客户端连接，已启动的原生容器继续运行。

| 工具 | 已支持的常用操作 |
| --- | --- |
| Docker CLI | 拉取镜像、打标签、导入导出 OCI 归档、创建和启停容器、交互式 `exec`、日志、统计及事件监听 |
| Docker Compose | 多服务编排、健康检查、启动依赖、服务名互访、动态端口、持久化卷、项目日志及交互终端 |
| Docker Buildx | 连接原生 BuildKit，通过 `--load` 将构建结果导入 `container` 镜像库 |
| `container` 插件 | `container docker`、`container compose`、`container buildx`，自动选择项目上下文 |

构建前用 `container builder status` 查看原生构建器。若尚未运行，执行 `container builder start`。在 Dockerfile 所在目录构建并核对镜像。

```bash
docker --context container-intel buildx build --load -t localhost/demo:dev .
container image inspect localhost/demo:dev
```

## Linux 虚拟机

在「Linux 虚拟机 → 新建虚拟机」选择系统、软件源和资源配置。控制台会准备根文件系统、创建持久化磁盘、启动 Linux 并初始化用户。相同发行版和软件源可复用本地模板。

<img src="./docs/assets/intel/create-machine.png" width="640" alt="新建 Linux 虚拟机窗口，选择 Ubuntu 24.04 LTS、USTC 软件源和日常开发预设，默认不共享 Mac 主目录">

| 系统 | 版本 | 软件包管理器 |
| --- | --- | --- |
| Ubuntu | 24.04 LTS | `apt` |
| Debian | 13 | `apt` |
| Alpine Linux | 3.22 | `apk` |
| 自定义 rootfs | 用户提供的可信 OCI 镜像 | 由镜像决定 |

三个预设均为精简的命令行系统，使用 BusyBox init。需要完整 `systemd` 环境时，请按 [自定义镜像要求](./docs/container-machine.md#bring-your-own-image) 准备镜像。

### 创建与日常使用

| 操作 | 控制台提供的功能 |
| --- | --- |
| 分配资源 | 选择轻量、日常开发或编译构建预设，也可单独调整 CPU 和内存。默认分配 2 核、4 GiB 内存 |
| 共享 Mac 主目录 | 默认不共享，可根据需要改为只读或读写。开启读写后，虚拟机可以修改和删除 Mac 主目录中的文件 |
| 跟踪创建进度 | 查看当前阶段、分步耗时、总用时和因缓存而跳过的步骤。任务可在后台运行，刷新同一标签页可恢复查看 |
| 处理启动问题 | 失败时查看具体原因和处理建议。若磁盘已创建，可直接查看启动日志并再次启动，无需重复创建 |
| 打开终端 | 创建成功后直接进入 Linux。普通用户终端与 Root 终端分别保留会话 |
| 传输文件 | 浏览目录、上传和下载文件，重名时确认是否覆盖。单文件上限为 2 MiB |
| 管理虚拟机 | 启动、停止、重启、设为默认或删除已关机的机器。设置页区分当前运行配置与下次启动配置 |

默认用户沿用创建时的 Mac 用户名、UID 和 GID。三个预设自动安装 `sudo` 并启用免密授权，可用 `sudo -i` 进入 Root 环境。Mac 登录密码不会复制到 Linux。虚拟机会转发 Mac 的 SSH 代理，请只使用可信的系统镜像。

### 软件源与加速镜像

控制台根据 Mac 的地区设置和所选发行版推荐软件源。中国大陆地区优先展示中国教育网 CERNET 和中国科学技术大学 USTC，默认仍使用发行版官方源。

创建时选择的软件源会在初始化时应用。已有预设虚拟机可在「设置 → 软件管理」切换源、恢复默认或补装 `sudo`，无需重建机器。切换前会验证候选源的软件索引，保留发行版签名校验，遇到手动修改的源配置时不会直接覆盖。

这些设置用于 Linux 内部的 `apt` 或 `apk`。Docker Hub 的下载加速见下节「Registry 镜像加速」。

### Registry 镜像加速

在控制台「软件 → 镜像加速 → 配置镜像加速」中可图形化管理镜像站列表（支持快捷添加常用站点），也可编辑 `~/.config/container/config.toml`：

```toml
[registry]
mirrors = ["docker.1ms.run", "proxy.1panel.live", "docker.1panel.live"]
```

拉取 Docker Hub 镜像时会并发探测全部配置地址（结果缓存 10 分钟），自动选用列表中最靠前的可连通站点；全部不可达时直连 Docker Hub。其他仓库（ghcr.io 等）和本地镜像不受影响。安装离线包时可用 `--mirror` 或环境变量 `CONTAINER_REGISTRY_MIRROR` 直接写入该配置。

## 网络与本地域名

在「网络 → 本地 DNS 域名」配置解析规则后，可以从 Mac 按名称访问服务。添加或删除本机解析规则需要 macOS 管理员授权，目标服务仍需监听来宾网卡和相应端口。

![网络页的本地 DNS 设置，包含添加域名、查看默认域和启用虚拟机域名的入口](./docs/assets/intel/local-dns.png)

| 访问目标 | 配置方式 | 示例地址 |
| --- | --- | --- |
| 普通容器 | 添加 `test` 并设为默认域，手动重启容器服务后创建名为 `web` 的容器 | `http://web.test:8080` |
| Linux 虚拟机 | 点击「启用虚拟机域名」，使用固定的 `.machine` 后缀，无需重启容器服务 | `http://dev.machine:8080` |
| Compose 项目内的服务 | 在同一项目网络中使用服务名和容器端口 | `http://web:8080` |

重启容器服务会中断正在运行的工作负载。仅通过 `localhost` 和映射端口访问时，可以跳过本地 DNS 配置。

## USB 与 HID 设备接入（实验性）

本分支通过 macOS IOKit 和 `IOUSBHost.framework` 枚举并接管用户选定的外接设备，使用 Linux USB/IP VHCI 将设备接入容器或虚拟机。增强内核为 `6.18.56-container-usb-hid`，驱动在编译时内置。

| 类别 | 内置驱动与接口 |
| --- | --- |
| 通用输入设备 | USB HID、HIDRAW、evdev、joydev、Apple HID、多点触控 |
| 游戏手柄 | Xbox（xpad）、Sony、Nintendo |
| 串口设备 | USB CDC ACM、CH340 / CH341、CP210x、FTDI、PL2303 |

在仓库根目录运行 `npm --prefix gui run build:usb` 可构建增强内核和两端助手。仓库提供[构建脚本、内核配置、依赖锁定、校验清单及离线恢复说明](./gui/usb/README.md)。

- **新建 Intel 虚拟机时**，控制台会自动选用已安装的增强内核。进入虚拟机详情的「USB 设备」页选择外设。没有安装增强内核时使用运行时默认内核。
- **新建普通容器时**，选择「启用 USB 支持」以加载内核并挂载接收助手，再从「设备与虚拟化」选择设备和目标容器。
- **每次接入都需单独确认**，macOS 会请求管理员授权。设备由来宾独占期间，Mac 上的程序无法继续使用它。使用完毕后请在设备页断开。

已使用合成 USB 手柄验证设备枚举、HIDRAW 报告、evdev 事件和断开流程。实体设备的独占授权和数据传输仍待实测。当前不开放内置设备、USB 集线器和大容量存储设备，也不支持依赖等时传输的音视频设备。

## 资源监控与开发工具

![虚拟机监控页，展示 CPU 与内存趋势、根文件系统和宿主机镜像占用、网络流量、块设备读写及进程数](./docs/assets/intel/machine-monitor.png)

- **运行概览与活动监视**展示宿主机、最近创建的容器和磁盘使用情况。容器及虚拟机详情提供 CPU 和内存趋势、网络收发、块设备读写、进程数及累计 CPU 时间。
- **虚拟机监控**分别显示来宾根文件系统容量和 Mac 上的磁盘镜像实际占用。默认每 5 秒采样，支持暂停、手动刷新和查看最近 30 次采样明细。
- **Kubernetes 工作区**可查看本地集群和节点，创建或删除集群、写入 kubeconfig，按命名空间查看 Pod、日志及 Service。查询需要安装 `kubectl`，共享镜像库模式还需构建 [cluster-shim](./BUILDING.md#building-cluster-shim)。
- **「构建」页**可以管理 BuildKit 构建器并从 Dockerfile 构建镜像。**「运行时命令」页**可以查看版本和系统属性。
- **「软件」页**以图标卡片展示已装组件（container CLI、内核、Docker 工具链、插件、镜像加速、cluster-shim）的安装状态，点击直达对应页面；支持配置镜像加速列表和一键开关登录自启动。

## 兼容范围

| 环境或能力 | 当前范围 |
| --- | --- |
| Intel Mac | 已在 macOS 15.7.4 和 26.7.3 上实机验证。Intel 来宾不提供 Rosetta 或嵌套虚拟化 |
| macOS 15 | 可使用默认 NAT 和本地 DNS。自定义网络及依赖它的 Compose 项目需 macOS 26 或更高版本 |
| Docker 工具链 | 已验证常用 CLI、Compose 和 Buildx 工作流。Docker API 1.47 仅覆盖部分端点，暂不支持运行中增删网络连接、自动重启策略、小数 CPU 配额、特权模式及 Swarm |
| USB/HID | 需要单独构建增强内核和助手。已验证合成设备，实体外设兼容性取决于设备和传输方式 |

详细限制和复验方法见 [Docker 兼容范围](./tools/docker/README.md#兼容范围)、[USB/HID 验证](./gui/usb/README.md#hid-驱动与验证)及 [Intel 移植记录](./docs/intel-macos-plan.md)。

## 项目文档与贡献

- [入门教程](./docs/tutorials/start-here.md) · [常用操作](./docs/how-to.md) · [命令参考](./docs/command-reference.md) · [技术概览](./docs/technical-overview.md)
- [Linux 虚拟机](./docs/container-machine.md) · [网络](./docs/networking.md) · [存储卷](./docs/volumes.md) · [本地集群](./docs/cluster.md)
- [Apple 上游项目](https://github.com/apple/container) · [官方安装与版本管理](https://github.com/apple/container#get-started) · [应用示例](https://github.com/apple/container-examples) · [Swift API 文档](https://apple.github.io/container/documentation/)
- [贡献指南](./CONTRIBUTING.md) · [Apache License 2.0](./LICENSE) · [第三方声明](./NOTICE.md)
