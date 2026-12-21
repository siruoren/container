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

## 验收

使用独立数据目录执行 `container system start`，用 `container run --rm --platform linux/amd64 alpine uname -m` 验证来宾输出 `x86_64`。随后验证默认联网、主机访问容器发布端口，以及 `container system stop` 和再次启动。每个里程碑通过后更新此文件并提交变更。

控制台 GUI 位于 `gui/`，启动和访问方式见 `gui/README.md`。所有控制台 API 需要启动时生成的 `Authorization: Bearer <token>`，不要使用无令牌地址。
