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
- 在容器页新建容器，或从镜像行直接运行。自定义和 HTTP 示例分别保留当前弹窗中的草稿。高级选项包括资源、工作目录、入口、环境变量、挂载、标签和启动设置。
- 资源行的更多操作菜单会预填目标。清理、删除等操作需确认。若使用旧版 CLI，请在清理存储卷之前核对 `container volume prune --help` 中的删除范围。
- macOS 15 支持默认 NAT 和 DNS，自定义网络需要 macOS 26 或更高版本。查询 Pods 和服务需要本机可用的 `kubectl`。

## Docker 工作区

首次使用请按 [Docker 安装和项目运行说明](../tools/docker/README.md) 准备客户端、原生服务和专用引擎。在「工作台 → Docker」查看版本、API socket、容器、镜像、存储卷、网络和 Compose 项目。这里的操作仅针对 `container-intel` 引擎。要查看原生 `container` 资源，请使用「资源管理」。

Compose 项目在终端启动。使用目录挂载时，请先将项目放入共享目录或按文档配置项目路径。主机已有 Docker 客户端时，可用 `docker --context container-intel compose ls` 核对 GUI 中的项目。

## USB 与 HID 设备接入（Intel Mac，实验功能）

从 `6.18.56-container-usb-hid` 开始，专用内核内建 USB HID、HIDRAW、evdev 和手柄驱动。旧的 `6.18.56-container-usb` 未启用 HID。可在容器终端执行 `uname -r` 检查版本。升级后请新建勾选「启用 USB 支持」的容器。详见 [驱动表、升级与报告读取测试](usb/README.md#hid-支持与升级)。

使用前请启动本机容器服务，确保 `CONTAINER_CLI` 指向可用的 Intel 安装。标准 Kata 内核通常没有编入 USB 支持。以下命令在 macOS 编译原生助手，并在临时 Alpine 容器内构建静态接收程序和独立的 amd64 Linux 内核。需要 Xcode 命令行工具、网络连接和数 GiB 可用磁盘空间。

```bash
npm --prefix gui run build:usb
```

默认产物放在 `~/.local/share/container-intel/usb`。可在构建和控制台启动时指定同一个 `CONTAINER_USB_ROOT`。编译脚本固定 Linux 6.18.56 源码、实测 `.config`、Alpine amd64 清单摘要和 75 个软件包，不修改全局默认内核。`REBUILD_KERNEL=1` 强制重建内核，`OFFLINE=1 VERIFY_ONLY=1` 在离线状态下验证工具链、助手和内核配置。详见 [USB 构建与恢复](usb/README.md)。

1. 在「新建容器」中勾选「启用 USB 支持」。已有容器需要使用 USB 内核和助手重新创建，不能给正在运行的 VM 替换内核。
2. 打开「设备与虚拟化」，选择目标外接设备和容器。先停止 Mac 上使用该设备的程序，核对设备 ID 与容器名称后确认接入。macOS 会请求管理员授权，仅为这次接入启动原生 USB 助手。请勿用 `sudo` 启动整个 GUI。
3. 在容器终端通过 `ls -l /dev/bus/usb/*` 或 `lsusb`（需安装 usbutils）检查设备。Linux 应用可能还需要对应驱动和设备节点权限。
4. 使用完后在设备页点「断开」。关闭浏览器标签页不会停止后台会话。停止目标容器或退出 GUI 服务会结束转发，设备可能重新枚举。

### 工作原理与边界

- IOKit 读取设备信息。`IOUSBHost.framework` 的 `DeviceCapture` 独占选中的设备，原先在 Mac 上访问它的程序会失去连接。只接入你信任的容器，接入后它可向设备发出读写请求。
- USB 请求经过一次性本机 Unix socket 和非 TTY 的 `container exec -i` 流交给 Linux `vhci_hcd`，不监听外部 USB/IP 端口。控制台等待来宾识别对应 VID/PID 并配置设备后才报告接入。仅挂载助手目录到 `/run/container-usb`，挂载为只读。
- 当前支持控制、批量和中断传输。内置设备、USB 集线器和大容量存储不开放接管。需要等时传输的摄像头和音频设备不在支持范围内。手机切换 USB 模式后可能需要刷新并重新接入。接入期间不要拔插正在读写的设备。
- `gui/usb/host.m` 实现 macOS 端，`guest.c` 实现 Linux 端，`gui/usb.mjs` 负责目标确认、授权和会话管理。

## 代码入口

| 文件 | 主要职责 |
| --- | --- |
| `server.mjs`、`session.mjs` | 静态页面、同源与令牌校验、资源查询和文件 API |
| `control.mjs`、`operations.ts` | CLI 参数校验、操作白名单和临时 Kubernetes 上下文 |
| `terminal.mjs` | 通过 WebSocket 和 node-pty 连接容器交互终端 |
| `src/App.vue`、`src/useRuntime.ts` | 导航、主题、服务状态和列表刷新 |
| `src/Overview.vue`、`src/Inventory.vue` | 概览、资源列表和行内操作 |
| `src/ContainerDetail.vue` | 配置、统计、日志、交互终端与文件浏览器 |
| `src/ResourceWorkspace.vue`、`src/workspaces/` | 构建、网络、机器、集群、工作负载、监控和诊断 |
| `src/RunDialog.vue`、`src/OperationDialog.vue` | 运行模板、操作表单、确认和结果展示 |

`/api/*` 请求使用 `Authorization: Bearer <令牌>`。WebSocket 连接需要同源并携带查询参数 `token=<令牌>`。`scripts/prepare-pty.mjs` 在安装和启动时检查 macOS 下 `node-pty` 的 `spawn-helper` 执行权限。

## 开发检查

```bash
npm --prefix gui run typecheck
npm --prefix gui run build
node --test gui/tests/*.test.mjs
PLAYWRIGHT_CHANNEL=chrome npm --prefix gui run test:e2e
```

浏览器测试使用本机 Google Chrome，在 `127.0.0.1:4189` 预览生产构建，拦截 API 并返回固定测试数据，不会创建或删除真实资源。使用 Playwright 自带的 Chromium 时，先在 `gui/` 下运行 `npx playwright install chromium`，再省略 `PLAYWRIGHT_CHANNEL` 运行测试。
