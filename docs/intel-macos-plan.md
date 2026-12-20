# Intel Mac 移植计划

目标是在本机通过 `container` CLI 运行原生 `linux/amd64` 容器。基线机器为 Core i9-9980HK、macOS 15.7.4、Xcode 26.3，`kern.hv_support` 为 `1`。移植在 `intel-macos-support` 分支迭代。

## 里程碑

- [ ] 用锁定的依赖编译 x86_64 CLI 和服务，解决当前 Xcode 或 SDK 的编译障碍。
- [ ] 在独立的数据目录启动服务，确认 macOS 15 可用的默认网络路径。
- [ ] 为 Intel 主机选择可引导的 amd64 Linux 内核与对应的 vminit 文件系统。
- [ ] 使用开发版 CLI 拉取镜像并运行容器，核对 `uname -m`、容器退出状态、默认网络与端口转发。
- [ ] 复测核心容器命令，记录实际命令、结果、尚未覆盖的功能以及复现步骤。

## 验收

使用独立数据目录执行 `container system start`，用 `container run --rm --platform linux/amd64 alpine uname -m` 验证来宾输出 `x86_64`。随后验证默认联网、主机访问容器发布端口，以及 `container system stop` 和再次启动。每个里程碑通过后更新此文件并提交变更。
