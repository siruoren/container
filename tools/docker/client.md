# Intel Mac 的独立 Docker 客户端

从仓库根目录以普通用户运行。无需安装 Docker Desktop、OrbStack 或 Homebrew。安装器只安装客户端。启动 Apple `container` 后执行 `node tools/docker/engine.mjs start`，让 `container-intel` context 指向本机的 `native.sock`。详见[运行说明](README.md)。

```sh
# 如需自定义位置，在安装和启动服务前设置同一个绝对路径。
# export CONTAINER_DOCKER_ROOT="$HOME/Library/Application Support/container-intel/docker"
tools/docker/install-client.sh
root=${CONTAINER_DOCKER_ROOT:-"$HOME/.local/share/container-intel/docker"}
export PATH="$root/client/bin:$PATH"

docker --version
docker compose version
docker buildx version
docker-compose --version
```

以上 `PATH` 设置只对当前 shell 及其子进程生效。也可以直接运行 `"$root/client/bin/docker"` 和 `"$root/client/bin/docker-compose"`。安装器不会编辑 shell 配置、写入 `/usr/local`、访问钥匙串、登录镜像仓库或切换 context。

## 连接服务

服务启动并创建私有 context 后，可在子 shell 内显式选择目标，避免沿用其他 Docker 安装留下的连接设置。

```sh
(
  unset DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH
  export DOCKER_CONTEXT=container-intel
  docker context inspect container-intel --format '{{.Endpoints.docker.Host}}'
  docker version
  docker compose ls
  docker-compose ls
  docker buildx inspect
)
```

两个入口都把子进程的 `DOCKER_CONFIG` 设为自身所在的 `$root/client`，保留调用者的工作目录和参数。它们不会沿用外部 `DOCKER_CONFIG`，也无需迁移 `~/.docker`。请勿额外传入 `docker --config`，该参数会覆盖私有配置目录。`DOCKER_HOST`、`DOCKER_CONTEXT`、`BUILDX_CONFIG` 等显式环境变量仍然有效。

## 安装内容与校验

| 组件 | 版本 | 相对 `$root/client` 的路径 | 官方 SHA-256 清单 |
| --- | --- | --- | --- |
| Docker CLI | 29.10.2 | `libexec/docker` | [Darwin x86_64 压缩包](https://download.docker.com/mac/static/stable/x86_64/docker-29.10.2.tgz.sha256) |
| Compose | v5.8.1 | `cli-plugins/docker-compose` | [Darwin x86_64](https://github.com/docker/compose/releases/download/v5.8.1/docker-compose-darwin-x86_64.sha256) |
| Buildx | v0.39.1 | `cli-plugins/docker-buildx` | [Darwin amd64](https://github.com/docker/buildx/releases/download/v0.39.1/checksums-signed.txt) |

[`install-client.sh`](install-client.sh) 固定下载地址与 SHA-256。脚本在 `/private/tmp` 内校验文件并运行四条版本命令，全部成功后才替换上表三个文件和 `bin/docker`、`bin/docker-compose` 两个入口。重复安装保留私有 `config.json` 和 `contexts/`。

在 Intel macOS 26.7.3 上，三个文件的 SHA-256 均与官方清单一致。Docker CLI 静态包中的程序未签名，Compose 的内嵌 ad-hoc 签名未通过 `codesign --verify`，Buildx 通过了该检查。安装器按原样保留官方程序，不重签也不更改 macOS 安全设置。要求有效代码签名的设备可能无法使用这些发行文件。
