# Intel Mac 上的 Docker 工具

官方 Docker CLI、Compose、Buildx 和本机控制台共用 Apple `container` 的原生资源。`container-intel` 指向当前用户的 Unix socket。`engine.mjs` 接收 Docker HTTP 请求，按操作调用已有的 `container` CLI。Buildx 通过 `buildctl dial-stdio` 连接 Apple 构建器里的 BuildKit。整个流程无需启动 `dockerd`。

## 安装和启动

先按 [Intel 构建说明](../../BUILDING.md#intel-mac-分支) 准备原生运行时。需要 Node.js 22.2 或更高版本。若要用交互终端，先按 [GUI 说明](../../gui/README.md) 安装依赖，安装脚本会带上 `node-pty`。以下命令在仓库根目录执行。

```sh
base="$HOME/.local/share/container-intel"
export CONTAINER_INSTALL_ROOT="$base/install"
export CONTAINER_APP_ROOT="$base/app"
export CONTAINER_LOG_ROOT="$base/logs"
export CONTAINER_CLI="$base/install/bin/container"
export CONTAINER_DOCKER_ROOT="$base/docker"
"$CONTAINER_CLI" system status
tools/docker/install-client.sh
tools/docker/install-plugins.sh
node tools/docker/engine.mjs start
export PATH="$base/docker/client/bin:$base/install/bin:$PATH"
```

`install-client.sh` 下载并校验官方客户端及插件。已有客户端只更新项目脚本时可用 `tools/docker/install-desktop.sh`。签名情况和版本见 [客户端说明](client.md)。`install-plugins.sh` 提供 `container docker`、`container compose` 和 `container buildx` 三个入口，参数交给官方工具解析。

项目私有客户端默认使用 `container-intel`。使用 Mac 已有的 `docker` 时可以在单条命令中加 `--context container-intel`，也可以仅在当前终端运行 `export DOCKER_CONTEXT=container-intel`。系统默认上下文保持原样。自定义 `CONTAINER_DOCKER_ROOT` 时只注册私有客户端。第三方 SDK 可以使用 `DOCKER_HOST=unix://$CONTAINER_DOCKER_ROOT/native.sock`。该 socket 允许创建容器和挂载 Mac 路径，只授予可信的本地程序访问权限。

## 运行项目

```sh
docker --context container-intel ps -a
container list -a
docker --context container-intel compose up -d
docker --context container-intel compose ps
docker --context container-intel compose logs
docker --context container-intel compose down
```

在含 `compose.yaml` 的目录中执行项目命令，或通过 `-f` 指定文件。`container compose up -d` 使用同一入口。卷默认保留，明确需要清理项目数据时才用 `down -v`。绑定挂载直接使用 Mac 上已有的绝对路径。只需本机访问的端口建议显式指定 `127.0.0.1`。

- 容器 ID 沿用原生名称。`container list -a`、`docker ps -a` 和 GUI 都能看到同一容器。`docker ps` 默认只显示运行中容器。机器和集群内部实例遵循原生列表的过滤规则。
- 镜像来自原生 OCI 仓库。按摘要合并同一镜像的多个引用，CLI 可能按标签展开多行。卷和网络使用原生命令创建，保留 Compose 项目和服务标签。
- 项目网络依赖 macOS 26 的自定义网络能力。每个网络使用独立的 DNS 搜索域。对普通 Compose 自定义网络还会生成只读的来宾 `/etc/hosts`，根据同网服务的实际地址在 API 启停时更新，避免宿主机代理改写服务名。用户已有 hosts 挂载优先。直接在 API 外变更网络时，挂载记录可能要等下一次 API 启停才更新。不会更改 Mac DNS。
- `node tools/docker/engine.mjs status` 查看连接。`stop` 仅关闭连接服务，原生容器仍在运行。进行中的终端、构建和健康探测会中断。重新执行 `start` 后恢复访问。私有客户端支持 `docker desktop status`、`start`、`stop`、`restart` 和 `logs`。

## 构建和复验

先执行 `container builder status`，构建器未运行时用 `container builder start` 启动。在 Dockerfile 目录执行以下命令。

```sh
docker --context container-intel buildx inspect
docker --context container-intel buildx build --load -t localhost/demo:dev .
container image inspect localhost/demo:dev
```

`--load` 的输出由 BuildKit 以 OCI 格式写入 `container image load`。导入失败会让构建报错。构建缓存由原生构建器维护。BuildKit 拉取基础镜像的网络条件和原生运行时本地镜像缓存是两个因素，离线测试使用 `FROM scratch`。

在仓库根目录执行下列测试。实机测试要求当前用户运行原生服务和构建器，原生镜像库有 `alpine:3.20` 与 `busybox:1.37.0-musl`，且能创建自定义网络。脚本先校验项目上下文和 socket，再用随机名称创建、验证和清理自己的资源。

```sh
node --test tools/docker/*.test.mjs
node tools/docker/acceptance.mjs
```

## 兼容范围

当前实现覆盖 Docker API 1.47 的部分端点。实测包含容器创建和生命周期、前台退出码、日志、exec、镜像拉取和构建、Compose 双服务的健康依赖、服务名互访、具名卷和端口。API 版本用于协商。仅能连接并不能保证任意 Docker SDK 或 Compose 文件的全部操作均可用。

- 自定义网络必须在创建容器时指定。暂未提供运行时 `network connect`、`disconnect`、重命名、Swarm、特权模式、自动重启策略或小数 CPU 配额。需要重命名的 Compose 配置变更可能无法原地重建。
- 原生日志合并 stdout 与 stderr，缺少逐行时间戳。`events` 对监听期间的容器状态采样，可能遗漏短暂状态，不提供历史回放。原生快照没有持久化全部退出码。前台进程直接传递 CLI 退出码，脱离终端的历史退出码可能不可用。
- 健康探测由 API 进程在运行中的容器内执行。仅在原生服务和 API 都工作时使用 `service_healthy`。镜像拉取使用 `container` 的仓库配置。请先在原生客户端配置需要认证的仓库。

## 已有独立引擎数据

之前的实现把 `container-intel` 接到了独立引擎。启动程序只会更新能够通过描述和 `engine.sock` 路径确认的项目上下文，并把原访问地址保留为 `container-intel-dind`。不会把旧卷中的镜像混入原生列表，也不会自动删除旧容器或卷。旧引擎停止后，原生 `list -a` 仍能看到这个已停止的容器。确需取回旧数据时，可按 `io.container.intel.docker=engine` 标签及 `/var/lib/docker` 挂载核对原容器，用 `container start` 启动它后通过归档上下文读取。旧端口和代理转发器不再随本项目启动。
