# Intel Mac 移植计划

目标是在本机通过 `container` CLI 运行原生 `linux/amd64` 容器。基线机器为 Core i9-9980HK、macOS 15.7.4、Xcode 26.3，`kern.hv_support` 为 `1`。移植在 `intel-macos-support` 分支迭代。

## 里程碑

- [x] 用锁定的依赖编译 x86_64 CLI 和服务，验证 Xcode 26.3。
- [x] 在独立的数据目录启动服务，确认 macOS 15 的默认 NAT 路径。
- [x] 安装 Kata amd64 bzImage 和 amd64 vminit 文件系统。
- [x] 运行 `linux/amd64` Alpine，核对 `uname -m`、退出状态和 HTTP 端口转发。
- [x] 实测 BuildKit、exec、日志、统计、挂载和卷持久化。
- [ ] 验证容器服务重启、出站 HTTP、镜像归档及持久化 Linux 机器。
- [ ] 按本机能力验证控制台的资源、诊断和生命周期操作。

## 已验证

- `swift build -j 8 --disable-automatic-resolution` 构建全部服务成功。
- `swift test -j 6 --disable-automatic-resolution --skip TestCLI --skip IntegrationTests` 运行 1187 项测试，其中 3 项自定义网络测试按 macOS 26 要求跳过。
- 使用隔离安装的 CLI 运行平台选择、端口范围、挂载、exec 和卷的 26 项集成测试，全部通过。
- `alpine:3.20` 返回 `x86_64`。从 Alpine Dockerfile 构建 amd64 镜像并运行，返回 `intel-build-ok`。
- `python:3.12-slim` 发布到 `127.0.0.1:18080`，主机获得 `HTTP 200` 和 `intel-container-http`。从浏览器控制台启动的第二个 HTTP 容器在 `127.0.0.1:18081` 返回 `container-http`。
- 来宾可到达默认网关并经网关查询 DNS。本机系统代理启用时，来宾直连外部域名和测试公网 IP 均超时，出站联网仍需单独验证。

## 验收

使用独立数据目录执行 `container system start`，用 `container run --rm --platform linux/amd64 alpine uname -m` 验证来宾输出 `x86_64`。随后验证默认联网、主机访问容器发布端口，以及 `container system stop` 和再次启动。每个里程碑通过后更新此文件并提交变更。
