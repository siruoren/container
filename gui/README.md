# Container 本机控制台

`gui/` 是管理本机 `container` 的 Web 界面。它通过 Node.js 桥接服务访问 CLI，使用 Vue 3、TypeScript、Lucide 和 xterm.js。服务只监听 `127.0.0.1`。

## 启动

安装可用的 `container` CLI，并使用支持直接运行 TypeScript 的 Node.js 版本（如 Node.js 24）。在仓库根目录运行以下命令。

```bash
npm --prefix gui ci
npm --prefix gui run build
npm --prefix gui start
```

用浏览器打开终端输出的完整地址，格式为 `http://127.0.0.1:4173/#<64位十六进制令牌>`。请勿分享带令牌的链接。重新启动桥接服务后需要打开新地址。容器系统服务未启动时可在界面中启动。

使用隔离的 Intel 运行时，可以指定可执行文件和对应的目录。

```bash
CONTAINER_CLI=/path/to/container \
CONTAINER_APP_ROOT=/path/to/app \
CONTAINER_INSTALL_ROOT=/path/to/install \
CONTAINER_LOG_ROOT=/path/to/logs \
npm --prefix gui start
```

## 使用

- 侧栏分为工作台、资源管理、Kubernetes 和系统。桌面可以收起侧栏，窄屏通过左上角按钮打开导航。按 `⌘ K` 或 `Ctrl K` 搜索页面、容器、镜像和存储卷。
- 概览展示宿主机、最近创建的容器和磁盘用量。点击容器名称查看配置、统计、日志、终端和文件。统计默认每 5 秒采样，日志可选自动刷新。交互终端需要手动连接，离开详情页会断开会话。
- 新建容器时可搜索本地镜像、直接输入远程引用，或从镜像列表点运行。按行添加端口映射，默认仅限本机访问。启动命令、环境变量、挂载、资源与平台、标签按需展开。
- 在「容器 → 更多操作 → 运行 HTTP 示例」里选一个本机端口。启动后点「打开网页」，可看到 `container-http`。示例使用 BusyBox，停止示例容器时自动删除。
- 资源行的更多操作菜单会预填目标。清理、删除等操作需确认。若使用旧版 CLI，请在清理存储卷之前核对 `container volume prune --help` 中的删除范围。
- macOS 15 支持默认 NAT 和 DNS，自定义网络需要 macOS 26 或更高版本。查询 Pods 和服务需要本机可用的 `kubectl`。

## 创建 Linux 虚拟机

在「Linux 虚拟机 → 新建虚拟机」选择系统根文件系统（rootfs），核对自动生成的名称和硬件配置，点击「创建并启动」。默认分配 2 核、4 GiB，不共享 Mac 主目录。可选轻量或编译构建预设，也可逐项调整。

进度页显示当前阶段、各步骤用时和总耗时。使用本地模板时会标出跳过的步骤。点「后台运行」可以先做其他事，点击控制台顶部的「查看进度」回到任务。刷新同一标签页会尝试恢复进度。任务状态由本机控制台进程保管，重启控制台后请在虚拟机列表确认结果。

创建成功后可以直接「打开终端」。失败时可复制错误详情。若磁盘尚未创建，点「返回修改」保留原表单。如果已创建但未能启动，点「查看虚拟机」检查启动日志，再从详情启动，无需重复创建。

| Intel 系统预设 | 根文件系统来源 | 初始化方式 |
| --- | --- | --- |
| Alpine Linux 3.22 | Alpine 官方 amd64 镜像 | 自带 BusyBox init |
| Ubuntu 24.04 LTS | Ubuntu 官方 amd64 基础镜像 | 本地合入静态 BusyBox init |
| Debian 13 | Debian 官方 amd64 基础镜像 | 本地合入静态 BusyBox init |

这三个预设均为精简命令行系统，不包含完整的 systemd 服务环境。首次创建时，控制台按[系统清单](machineSystems.ts)中的摘要选取输入镜像，缺失时自动拉取，再通过[临时容器](machineRootfs.mjs)准备 rootfs。Alpine 使用内置的 BusyBox init 和精简的 `/etc/inittab`，Ubuntu 和 Debian 额外安装静态 BusyBox init。首次准备需要联网，先应用所选软件源并验证软件索引，再安装 `sudo` 并检查配置。任一步失败都不会缓存未完成的模板。

虚拟机默认用户沿用创建时 Mac 上的用户名、UID 和 GID，拥有来宾系统的免密 `sudo` 权限。普通用户终端执行 `sudo -n id -u` 应返回 `0`。用 `sudo -i` 可以进入管理员登录环境。Mac 登录密码不会同步到 Linux，`su -` 仍然需要目标账户的密码。已有预设虚拟机如果缺少 `sudo`，可在「设置 → 软件管理」点「补装 sudo」，确认后从当前源安装并验证免密权限，无需重建或重启。

如需 systemd，可选择「使用自定义 rootfs」，输入可信且包含 `/sbin/init`、`/bin/sh` 和用户初始化工具的 OCI 镜像。虚拟机会转发 Mac 的 SSH 代理，选择共享主目录时 Linux 进程还能访问对应文件。请参考 [自定义系统镜像要求](../docs/container-machine.md#bring-your-own-image)。

### 选择软件源

- 在「新建虚拟机」选择系统后，从「软件源」选择发行版官方源或镜像站。默认使用官方源。控制台根据 Mac 的地区设置排列推荐项，不查询公网 IP。中国大陆地区会优先列出中国教育网 CERNET 和中国科学技术大学 USTC。各系统可用站点以[软件源清单](machineMirrors.ts)为准，没有匹配站点时推荐官方源。
- 设置影响虚拟机中的 `apt` 或 `apk`，不会更改 Docker Hub 或 OCI 镜像的下载地址。各系统按软件源分别缓存到 `localhost/container-machines/`，更换源首次创建时需要准备对应模板。同一模板创建的各台机器独立保存修改。
- 已创建的机器在运行时打开「详情 → 设置 → 软件管理」，选择软件源后点「立即应用」，或点「恢复默认」还原首次切换前的发行版配置。无需重启。控制台会先验证候选源的索引，验证失败保留原配置。检测到手动改写的源文件时不覆盖。自定义 rootfs 创建时保持原有软件配置。
- APT 保留发行版密钥和仓库签名校验，Ubuntu 安全更新继续使用官方安全源。精简的 APT 镜像若没有系统 CA，首次访问 HTTPS 镜像时使用 Node 内置的公共根证书验证连接，再安装 `ca-certificates`。不会读取 Mac 钥匙串或关闭 TLS 验证。

## 使用 Linux 虚拟机

在「Linux 虚拟机」列表找到目标，点击「打开终端」即可进入普通用户的 Linux 主目录。已关机的机器先点「启动」。点击名称或「详情」可查看 IP、系统镜像、用户和当前配置。

| 要做的事 | 在详情页操作 |
| --- | --- |
| 安装软件或管理系统 | 点「Root 终端」，核对机器名后确认。用完点「退出 Root 并返回用户终端」。两个终端各自保留 Shell 状态。 |
| 传输文件 | 在「文件」页使用路径栏或面包屑切换目录。点「上传文件」后可改名，重名需确认覆盖。文件行右侧可下载。 |
| 查看资源 | 「监控」每 5 秒采样，显示 CPU、内存、根文件系统、网络、块设备读写和进程数。悬停或聚焦曲线后用方向键查看数值。「采样明细」保留本次打开监控页的最近 30 次采样。 |
| 检查启动问题 | 「日志」可切换系统输出和启动日志，筛选最近 200 行。 |
| 调整资源和权限 | 在「设置」调整 CPU 核数、内存（MiB）、Mac 主目录共享权限或启动内核。「保存」只改下次启动配置，「保存并重启」保存后会再次确认。取消重启仍会保留已保存的设置。 |
| 停机或重启 | 先保存工作并停止外设读写。停止会结束进程、终端和 USB 连接，保留磁盘。关机后才会显示删除入口，删除会永久移除虚拟机磁盘。 |

切换详情页签会保留终端，离开详情页或在 Shell 中执行 `exit` 会结束相应会话，虚拟机仍然运行。手动刷新可同步从命令行做出的变更。机器重启后需要重新连接终端和外设。

文件页使用普通用户权限，只处理 Linux 根文件系统内的目录和普通文件。单文件上传和下载均限 2 MiB，一个目录最多列出 4096 项。符号链接、挂载点、设备和 Mac 共享目录不支持通过文件页传输。按需在设置中选择「只读」或「读写」并重启，可从 Linux 终端通过与 Mac 相同的绝对路径访问主目录。开启读写允许虚拟机修改或删除 Mac 文件。

监控中的 CPU 100% 对应一个核心。根文件系统容量由来宾 `df` 报告，宿主机镜像占用是磁盘镜像在 Mac 上实际占用的空间。稀疏磁盘的来宾可用容量可能高于 Mac 剩余空间。

## 本地 DNS 域名

在「网络 → 本地 DNS 域名」配置后，Mac 上的程序可以通过名称访问运行中的 Linux 服务。名称解析只负责找到 IP，服务仍需监听来宾网卡和相应端口。使用 `localhost` 和已经映射的端口时可以跳过这一步。

- **Linux 虚拟机**使用固定的 `.machine` 后缀。点「启用虚拟机域名」并确认系统授权。如果虚拟机名为 `dev`，服务监听 `0.0.0.0:8080`，可从 Mac 打开 `http://dev.machine:8080`。无需重启虚拟机或设置容器默认域。
- **原生容器**可用「添加域名」注册 `test` 或 `dev.test` 等子域，然后点「设为默认」。控制台分别显示已保存和正在生效的默认域。保存后需手动重启容器服务，会中断正在运行的工作负载，请先保存工作。默认域为 `test` 时，新建的 `web` 容器可通过 `web.test` 访问。已有容器的名称不会自动改变。
- 添加和删除需要通过 macOS 窗口授权一次，控制台不接收密码。规则会影响本机所有应用对相应后缀的查询，不向局域网或公网发布服务。删除容器默认域前，先清除或更换默认值，再重启服务。控制台保留其他自定义解析规则和 `--localhost` 映射。详见[网络说明](../docs/networking.md)。

## Docker 工作区

按 [Docker 工具安装说明](../tools/docker/README.md) 启动原生服务，进入「工作台 → Docker」连接 API。展开「连接详情与版本」可查看官方客户端、插件、上下文和本机 Unix socket。断开 API 会中断客户端连接，运行中的原生容器继续工作。

在 `compose.yaml` 所在目录运行 `docker --context container-intel compose up -d`。页面按原生标签显示项目和服务。「容器」「镜像」「存储卷」「网络」都来自 Apple `container`，在此执行的停止和删除也会影响「资源管理」中的同一资源。

表单下拉菜单支持键盘方向键、Home、End 和输入首字母定位。Enter 确认选择，Esc 收起菜单并保留原值，Tab 继续下一项。高对比度模式下确认框沿用系统指示器。

## USB 与 HID 设备接入（Intel Mac，实验功能）

USB 专用内核内建 HID、HIDRAW、evdev 和手柄驱动。设备接入并绑定驱动后，应用可以通过 `/dev/hidrawN` 读取原始报告，通过 `/dev/input/eventN` 读取输入事件。具体节点取决于设备类型。详见 [HID 驱动与验证](usb/README.md#hid-驱动与验证)。

使用前请启动本机容器服务，确保 `CONTAINER_CLI` 指向可用的 Intel 安装。标准 Kata 内核通常没有编入 USB 支持。以下命令在 macOS 编译原生助手，并在临时 Alpine 容器内构建静态接收程序和独立的 amd64 Linux 内核。需要 Xcode 命令行工具、网络连接和数 GiB 可用磁盘空间。

```bash
npm --prefix gui run build:usb
```

默认产物放在 `~/.local/share/container-intel/usb`。可在构建和控制台启动时指定同一个 `CONTAINER_USB_ROOT`。编译脚本固定 Linux 6.18.56 源码、实测 `.config`、Alpine amd64 清单摘要和 75 个软件包，不修改全局默认内核。`REBUILD_KERNEL=1` 强制重建内核，`OFFLINE=1 VERIFY_ONLY=1` 在离线状态下验证工具链、助手和内核配置。详见 [USB 构建与恢复](usb/README.md)。

- **虚拟机**在 Intel Mac 控制台中创建时自动选用已经构建的内核。驱动在编译时内置，无需单独启用。优先使用 `CONTAINER_USB_ROOT/bzImage`，未指定时依次查找 `~/.local/share/container-intel/usb-hid/bzImage` 和 `~/.local/share/container-intel/usb/bzImage`。未安装本地内核时使用运行时默认内核。已有机器如果仍在使用不含驱动的默认内核，可在「设置」选择「使用内置驱动的内核」，保存并重启后生效。不会覆盖自定义内核。选择实体外设时打开目标虚拟机的「USB 设备」页，目标固定为当前机器。
- **容器**在「新建容器」中勾选「启用 USB 支持」。启动后从「设备与虚拟化」选择外设和目标容器。

1. 先停止 Mac 上使用该设备的程序。点击「接入」，核对设备 ID 和目标后确认。macOS 会请求管理员授权，仅为这次接入启动原生 USB 助手。请勿用 `sudo` 启动整个 GUI。
2. 在 Linux 终端通过 `ls -l /dev/bus/usb/*` 或 `lsusb`（需安装 usbutils）检查设备。应用可能还需要对应驱动和设备节点权限。
3. 使用完后在原设备页点「断开」。关闭浏览器标签页不会停止后台会话。停止目标容器或虚拟机、退出 GUI 服务都会结束转发，设备可能重新枚举。

### 工作原理与边界

- IOKit 读取设备信息。`IOUSBHost.framework` 的 `DeviceCapture` 独占选中的设备，原先在 Mac 上访问它的程序会失去连接。只接入你信任的容器或虚拟机，接入后它可向设备发出读写请求。
- USB 请求经过一次性本机 Unix socket 和非 TTY 的 `container exec -i` 流交给 Linux `vhci_hcd`，不监听外部 USB/IP 端口。控制台等待来宾识别对应 VID/PID 并配置设备后才报告接入。容器只读挂载助手目录到 `/run/container-usb`。虚拟机在接入时临时将接收程序写入来宾 `/run` 下的私有目录，启动后清理程序文件，不需要共享 Mac 主目录。
- 当前支持控制、批量和中断传输。内置设备、USB 集线器和大容量存储不开放接管。需要等时传输的摄像头和音频设备不在支持范围内。手机切换 USB 模式后可能需要刷新并重新接入。接入期间不要拔插正在读写的设备。
- `gui/usb/host.m` 实现 macOS 端，`guest.c` 实现 Linux 端，`gui/usb.mjs` 负责目标确认、授权和会话管理。

## 代码入口

| 文件 | 主要职责 |
| --- | --- |
| `server.mjs`、`session.mjs` | 静态页面、同源与令牌校验、资源查询和文件 API |
| `control.mjs`、`operations.ts` | CLI 参数校验、操作白名单和临时 Kubernetes 上下文 |
| `terminal.mjs` | 通过 WebSocket 和 node-pty 连接容器和虚拟机终端 |
| `src/workspaces/Machines.vue`、`src/machines/` | 虚拟机列表、详情、终端、文件、监控、日志、USB 和设置 |
| `machines.mjs`、`machineSettings.mjs` | 运行实例核对、启停、启动配置、日志和按机器互斥的操作 |
| `machineFiles.mjs`、`machineStats.mjs` | 虚拟机普通用户文件传输与资源采样 |
| `src/App.vue`、`src/useRuntime.ts` | 导航、主题、服务状态和列表刷新 |
| `src/Overview.vue`、`src/Inventory.vue` | 概览、资源列表和行内操作 |
| `src/ContainerDetail.vue` | 配置、统计、日志、交互终端与文件浏览器 |
| `src/ResourceWorkspace.vue`、`src/workspaces/` | 构建、网络、机器、集群、工作负载、监控和诊断 |
| `src/RunDialog.vue`、`src/run/`、`src/HttpExampleDialog.vue` | 容器配置控件和独立 HTTP 示例 |
| `src/MachineDialog.vue`、`machineSystems.ts`、`machineRootfs.mjs` | 系统选择、资源配置和 rootfs 准备 |
| `machineCreation.mjs`、`src/useMachineCreation.ts`、`src/machines/MachineProgress.vue` | 创建任务、进度恢复和失败诊断 |
| `machineMirrors.ts`、`machineSources.mjs`、`machinePackages.mjs` | 地区推荐、系统软件源切换和 sudo 安装 |
| `dns.mjs`、`src/workspaces/LocalDNS.vue` | 本机域名解析和容器默认域 |
| `src/OperationDialog.vue` | 其他操作的表单、确认和结果展示 |

`/api/*` 请求使用 `Authorization: Bearer <令牌>`。WebSocket 连接需要同源并携带查询参数 `token=<令牌>`。`scripts/prepare-pty.mjs` 在安装和启动时检查 macOS 下 `node-pty` 的 `spawn-helper` 执行权限。

## 开发检查

```bash
npm --prefix gui run typecheck
npm --prefix gui run build
node --test gui/tests/*.test.mjs
PLAYWRIGHT_CHANNEL=chrome npm --prefix gui run test:e2e
```

浏览器测试使用本机 Google Chrome，在 `127.0.0.1:4189` 预览生产构建，拦截 API 并返回固定测试数据，不会创建或删除真实资源。使用 Playwright 自带的 Chromium 时，先在 `gui/` 下运行 `npx playwright install chromium`，再省略 `PLAYWRIGHT_CHANNEL` 运行测试。
