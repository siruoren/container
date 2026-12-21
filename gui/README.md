# Container Control GUI

本地控制台采用 **Node 桥接服务 + Vue 3/TypeScript + xterm.js/node-pty** 分层实现：

- `server.mjs`：只绑定 `127.0.0.1`，提供静态页面、同源校验、启动令牌校验和 JSON API；新增容器文件列表、上传、下载、统计和创建接口。
- `control.mjs`：封装 `container` CLI，只接受 `operations.ts` 白名单中登记的动作，不执行浏览器传来的任意命令；Kubernetes 查询会从临时 kubeconfig 解析并显式传递 context。
- `terminal.mjs`：通过 WebSocket 将容器 `exec --interactive --tty` 连接到 xterm.js。
- `src/`：Vue 视图层，`App.vue` 负责资源列表与容器创建，`ContainerDetail.vue`（Info / Stats / Logs / Terminal / Files）、`FileBrowser.vue`、`StatsCard.vue`、`ResourceWorkspace.vue` 分别负责容器详情、文件、统计和集群/机器/构建/网络/诊断视图；`OperationsPanel.vue` 负责剩余资源操作表单，`ContainerTerminal.vue` 负责真实交互终端，`HeroAction.vue` 通过 React 根节点挂载 HeroUI 按钮。

## 启动

在本机已完成 `container` 安装并启动服务后运行：

```bash
npm --prefix gui install
npm --prefix gui run build
npm --prefix gui start
```

启动后终端会输出带一次性启动令牌的地址，例如：

```text
http://127.0.0.1:4173/#<64位十六进制令牌>
```

必须使用启动时输出的完整地址访问；`/api/*` 请求需要 `Authorization: Bearer <令牌>`，WebSocket 终端连接需要同源且携带查询参数 `token=<令牌>`。

如果使用隔离的 Intel 运行时，启动 GUI 前指定对应环境变量：

```bash
CONTAINER_CLI=/path/to/container \
CONTAINER_APP_ROOT=/path/to/app \
CONTAINER_INSTALL_ROOT=/path/to/install \
CONTAINER_LOG_ROOT=/path/to/logs \
npm --prefix gui start
```

## 开发检查

```bash
npm --prefix gui run typecheck
npm --prefix gui run build
```

`scripts/prepare-pty.mjs` 会在安装和启动时补齐 macOS 下 `node-pty` 的 `spawn-helper` 执行权限，避免 PTY 因 `posix_spawnp failed` 无法启动。
