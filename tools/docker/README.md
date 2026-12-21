# Intel Mac 上的 Docker 工具

本分支在 Intel `container` 运行时中启动专用 Linux 虚拟机，运行固定镜像摘要的 Docker Engine。CLI、Compose、Buildx、开发工具和本机控制台都可以通过同一个 Unix socket 访问它。Docker 和原生 `container` 各自管理容器、镜像、卷和网络。

## 首次安装

先按 [Intel 构建说明](../../BUILDING.md#intel-mac-分支) 安装并启动原生服务。需要 Node.js 22 或更新版本，运行 GUI 时推荐 Node.js 24。以下命令从仓库根目录执行。

```bash
base="$HOME/.local/share/container-intel"
export CONTAINER_INSTALL_ROOT="$base/install"
export CONTAINER_CLI="$CONTAINER_INSTALL_ROOT/bin/container"
export CONTAINER_APP_ROOT="$base/app"
export CONTAINER_DOCKER_ROOT="$base/docker"
"$CONTAINER_CLI" system status
tools/docker/install-client.sh
tools/docker/install-plugins.sh
node tools/docker/engine.mjs start
export PATH="$CONTAINER_DOCKER_ROOT/client/bin:$CONTAINER_INSTALL_ROOT/bin:$PATH"
```

安装器在私有目录安装 Docker CLI、Compose、Buildx 和本项目提供的 `desktop` 插件。`install-plugins.sh` 安装 `container docker`、`container compose` 和 `container buildx`。如果只更新本项目的插件逻辑，运行 `tools/docker/install-desktop.sh` 和 `tools/docker/install-plugins.sh` 即可。

首次启动会在私有客户端中创建并选中 `container-intel`。如果启动时 PATH 中有另一套 Docker CLI，启动程序也会在其配置里注册同名 context，保留原默认选择。同名 context 指向其他 socket 时会报错并保留原配置。已有用户只需设置上面的 PATH 或直接执行 `docker --context container-intel ps`。

**签名与校验**　安装器按锁定的 SHA-256 校验下载。在本机，CLI 未签名，Compose 的 ad-hoc 签名未通过 `codesign --verify`，Buildx 校验通过。要求有效签名的 Mac 可能拒绝启动这些程序。发布地址和校验依据见 [客户端安装说明](client.md)。

## 运行项目

```bash
docker --context container-intel version
docker --context container-intel run --rm hello-world
docker --context container-intel buildx inspect
# 进入含 compose.yaml 的项目目录后执行
docker --context container-intel compose up -d --wait
docker --context container-intel compose ps
docker --context container-intel compose logs --tail 100
docker --context container-intel compose down
```

也可以通过原生 CLI 执行 `container compose up -d`、`container buildx build --load .` 或 `container docker ps`。私有客户端的 `docker-compose` 入口调用同一版本的 Compose。外部 SDK 可将 `DOCKER_HOST` 设为 `unix://$HOME/.local/share/container-intel/docker/engine.sock`。若客户端已有 `DOCKER_CONTEXT`，先在当前 shell 取消该变量，或在命令行明确使用 `--context`。

## 目录、端口与持久化

- 默认仅共享 `$CONTAINER_DOCKER_ROOT/shared`，在虚拟机中保持相同的绝对路径。Compose 相对路径以项目目录解析，使用 bind mount、配置文件或文件型 secret 的项目应放在共享目录内，或显式共享项目目录。Dockerfile 的普通构建上下文由客户端上传。
- 首次启动时可指定 `node tools/docker/engine.mjs start "$HOME/Projects/demo"`。若引擎已创建，在确认可以中断其服务后执行以下命令。`reconfigure` 会删除并重建已停止的外层虚拟机容器，请一次传入全部需要共享的项目目录。引擎数据卷会保留。只共享你允许 Docker 工作负载读写的目录。

```bash
node tools/docker/engine.mjs stop
node tools/docker/engine.mjs reconfigure "$HOME/Projects/demo"
```

- 镜像、内层容器、构建缓存和 Docker 卷保存在原生卷 `container-intel-docker-data` 的 `/var/lib/docker`。默认稀疏卷上限为 64 GiB，实际可写空间受宿主剩余容量限制。删除该原生卷会丢失这些数据。创建或重配置时可通过 `CONTAINER_DOCKER_CPUS`、`CONTAINER_DOCKER_MEMORY` 调整默认的 4 核与 4 GiB。
- 本机转发器每秒同步 Docker 发布的 TCP 和 UDP 端口。默认在 Mac 回环地址监听，端口冲突会记入 `$CONTAINER_DOCKER_ROOT/network.log` 并重试。`CONTAINER_DOCKER_BIND=all` 可让原本发布到所有接口的端口也在 Mac 全接口监听。此选项可能把服务暴露到局域网，修改后需停止并启动引擎。显式回环发布仍只转发到回环。
- `host.docker.internal` 和 `gateway.docker.internal` 解析至 vmnet 网关。目标 Mac 服务须能通过该网关访问。DNS 转发使用宿主首个 IPv4 解析器，未覆盖所有 VPN 分域解析和 TCP DNS 情形。macOS 开启本机回环 HTTPS 代理时，引擎会通过限定来源的转发器访问该代理。代理配置发生变化后可停止并重配置，`CONTAINER_DOCKER_PROXY=off` 可禁用自动检测。
- 专用虚拟机需要 Linux 容器能力和可写的内核参数，以运行嵌套容器及其网络。引擎 socket 只供本机用户访问。能访问它的程序可管理所有内层资源并读写已共享目录，请勿公开该 socket。

## 管理与验收

私有 CLI 支持 `docker desktop start`、`stop`、`restart`、`status`、`status --format json`、`version` 和 `logs`。这是本项目提供的本地管理插件。GUI 的「工作台 → Docker」展示引擎、API、插件版本和 Compose 项目，支持查看容器日志、启停和清理资源。项目的创建和销毁通过 Compose CLI 执行。原生运行时重启后，执行 `node tools/docker/engine.mjs start` 可恢复引擎及端口转发。

```bash
node tools/docker/engine.mjs status
node --test tools/docker/*.test.mjs
docker --context container-intel pull alpine:3.22
node tools/docker/acceptance.mjs container-intel "$CONTAINER_DOCKER_ROOT/shared"
```

集成测试会创建临时 Compose 项目并清理它自己的资源。离线时，若已保存 USB 构建所用的 Alpine 归档，可用 `docker --context container-intel load -i "$HOME/.local/share/container-intel/usb/alpine-amd64.oci.tar"` 替代上面的拉取步骤。

| 已验证范围 | 结果 |
| --- | --- |
| Engine 和独立 CLI | 29.10.2，API 1.57，完成拉取、加载、运行、检查和重启恢复 |
| Compose 5.8.1 | 双服务、健康检查、服务 DNS、环境变量、日志、exec、挂载和命名卷跨重建持久化 |
| Buildx 0.39.1 与 BuildKit 0.35.2 | `docker` 驱动在 amd64 上离线构建并 `--load` |
| 网络与资源限制 | 动态回环 HTTP、TCP/UDP 转发、端口冲突恢复、CPU 和内存限额 |

本分支尚未实现 Docker Desktop 的 Extensions、Scout、账户与凭据助手管理、Desktop Kubernetes 设置或完整桌面应用集成。原生集群功能独立于 Docker Engine。当前验证仅覆盖 Intel amd64，未验证跨架构模拟、全部第三方插件或全部 Desktop 专有接口。
