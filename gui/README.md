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
node --test gui/tests/status.test.mjs
PLAYWRIGHT_CHANNEL=chrome npm --prefix gui run test:e2e
```

浏览器测试使用本机 Google Chrome，在 `127.0.0.1:4189` 预览生产构建，拦截 API 并返回固定测试数据，不会创建或删除真实资源。使用 Playwright 自带的 Chromium 时，先在 `gui/` 下运行 `npx playwright install chromium`，再省略 `PLAYWRIGHT_CHANNEL` 运行测试。
