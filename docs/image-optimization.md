# NeroNet 2.3.0 镜像优化与无 VNC 验证

Required Notice: Copyright 2026 NeroNet 项目组

2.3.0 将 QQ 安装移到容器启动阶段，移除 VNC，并缩减 Node 符号和多余桌面图标。保留 QQ 所需 Xvfb、GTK、NSS、GBM/Mesa、完整 Noto Sans 中日韩字形、网页扫码及原生扫码/截图工具。

## 当前镜像命名与架构

正式标签统一为 `neronet:<上游版本>-linux-<架构>`；例如 `neronet:2.3.0-linux-amd64` 与 `neronet:2.3.0-linux-arm64`。这能从标签直接看出版本和完整架构，避免旧式 `amd` / `arm` 简写。

| 平台 | 基本标签 | 说明 |
| --- | --- | --- |
| `linux/amd64` | `neronet:2.3.0-linux-amd64` | amd64 / x86_64，64 位 |
| `linux/arm64` | `neronet:2.3.0-linux-arm64` | arm64 / aarch64，64 位 |

不提供 32 位镜像。arm64 必须按对应平台独立构建，使用 arm64 上游发行包和基础镜像；QQ 真机验收仍待完成。下文的历史隔离测试不是 arm64 真机登录结论。

`PLATFORM` 默认跟随 Docker 服务端架构；未设置 `IMAGE` 时，构建脚本自动生成上述格式。`BUILD_TARGET=runtime-base` 追加 `-runtime-base`，`FFMPEG_VARIANT=distribution` 追加 `-distribution`，同时选择时为 `-runtime-base-distribution`。Compose 默认拉取 GHCR 多架构镜像，由 Docker 自动选择平台。要使用本地构建的镜像，可将 `NERONET_IMAGE` 设为上表中的标签。

## GHCR 发布与校验

[GitHub Packages](https://github.com/yukangxi/neronet-linux-container/pkgs/container/neronet-linux-container) 已提供 `2.3.0` 多架构镜像及 `2.3.0-linux-amd64`、`2.3.0-linux-arm64` 两个单架构标签。执行以下命令可查看清单。

~~~sh
docker buildx imagetools inspect ghcr.io/yukangxi/neronet-linux-container:2.3.0
~~~

发布时 `latest` 与 `2.3.0` 指向同一多架构索引。固定部署请使用版本标签或摘要。2.3.0 索引摘要为 `sha256:ac5d9f32d256b6ec56ebfebcf32b050469a7e7c170b3ae70bc0b57d77ac1a522`。索引中两个平台的摘要分别与对应的单架构标签及[构建报告](../artifacts/image-build-result.json)中记录的镜像 ID 一致。

## 镜像大小与计量

2026-12-13 在当前 amd64 Docker 主机以 `docker image inspect --format '{{.Size}}'` 比较。Size 是 Docker 报告的镜像大小，不等同于推送传输的压缩字节数、卷占用或文件系统 du 值。

| 对象 | Docker Size（bytes） | 说明 |
| --- | ---: | --- |
| `neronet:2.2.2` | 2,611,618,860 | 旧含 QQ 镜像 |
| `neronet:2.2.2-runtime-qq` | 1,311,967,276 | 第一轮运行时安装 QQ |
| 本轮前的 2.3.0 | 1,147,160,826 | 镜像 ID `00f1f0f28ec3`，18 层 |
| 本轮无 VNC 镜像 | **1,076,020,351** | 镜像 ID `42945220dace`，17 层 |
| 本轮相对上一版 2.3.0 | **减少 71,140,475（6.20%）** | 同一 Docker inspect 口径 |
| 相对第一轮 runtime QQ 镜像 | 减少 235,946,925（17.98%） | 不含 QQ 程序的版本间比较 |
| 相对旧含 QQ 镜像 | 减少 1,535,598,509（58.80%） | QQ 转移到独立卷也计入差异 |

QQ 客户端、登录态、聊天数据和 native 缓存仍位于独立卷。上述优化验收阶段未删除宿主历史镜像、构建缓存或生产卷；后续按用户要求清理了旧闲置镜像，详见文末的镜像整理记录。

## 本轮新增缩减

1. **删除 VNC 服务及其依赖。** apt 不再安装 `x11vnc`；构建阶段从已校验的官方入口删除整段密码生成与服务启动逻辑；不再暴露 5900。Compose 的端口/环境示例、日志转发和当前使用说明同步清理。旧卷中的密码与日志不再读取或转发，也不自动删除用户文件。网页没有 VNC 按钮或远程桌面路由，历史 CHANGELOG 保留历史事实。
2. **剥离 Node 的调试/静态符号。** x64 原文件 126,879,696 B，`strip --strip-unneeded` 后 108,704,560 B，文件级减少 **18,175,136 B**。动态导出保留，不修改 native manifest 的组件；损失的是原生调试和符号化信息。binutils 只存在于构建阶段。
3. **排除冗余 Ubuntu 图标主题。** 安装前用 dpkg `path-exclude` 排除 Humanity、Humanity-Dark、ubuntu-mono-dark/light、LoginIcons 的内容，保留完整 Adwaita 和 hicolor。五目录基线合计 18,265,796 B apparent-size、31,780,864 B allocated，含目录和链接，不能直接作为最终镜像收益。主题包间有强依赖环，故不强制卸载 GTK 所需主题包。
4. **在 COPY 时设置网页文件权限。** `COPY --chmod=755` 同时保留目录执行位和文件可读性，避免后置递归 chmod 把文件写入第二层。构建脚本以 UID 1000 检查网页入口及所有模块/资源可读，防止降权后 EACCES。

只读 apt 模拟显示，移除 VNC 可避免 13 包闭包，Installed-Size 合计 9,715 KiB：`x11vnc libvncclient1 libvncserver1 liblzo2-2 libsasl2-2 libsasl2-modules-db tk tcl tcl8.6 tk8.6 libtcl8.6 libtk8.6 libxft2`。这是包元数据估计，不能与文件大小相加当作最终 Size 差值。

## 继续保留的上一轮优化

- QQ 按固定版本/架构/SHA-256 在启动时下载并装入 `/opt/QQ` 卷，镜像不含 QQ 程序。
- 默认复用官方 LGPL FFmpeg，避免 Ubuntu FFmpeg 的额外依赖闭包。保留音频所需 `libpulse0` 等运行依赖。
- Noto Sans Regular/Bold 全部中日韩字形保留，安装时仅排除 Noto Serif 两个文件（53,581,248 B 基线）。生成 `zh_CN.UTF-8` 后清理 i18n 编译输入（15,628,516 B 基线）。
- 不安装 man/info/lintian 资料；保留许可证、版权、FFmpeg 的 LICENSE/README，清理 apt 索引和包缓存。
- native 发行文件仅保存于 `/opt/neronet/native-dist`，目标是空挂载点，启动时校验并原子同步到独立卷。
- `runtime-base` target 缓存稳定大层，网页修改只重建小层；构建上下文排除测试、截图、文档、Git、归档、日志和环境文件。

`libgbm1 → mesa-libgallium → libllvm20` 是实际强依赖链。FFmpeg、LLVM、Gallium 均已 stripped，再 strip 实测减少 0 B。系统翻译目录已为空，运行 locale 约 3.6 MiB；不继续裁中文字体或强删图形库。

默认 LGPL FFmpeg 支持 MP3、Opus、AAC、PCM、PNG、MJPEG、MPEG4 与 X11 抓屏，不提供独立 ffprobe 或 libx264/libx265 编码器。需要这些功能时以 `FFMPEG_VARIANT=distribution` 构建，体积会增加。

## 发行物信任与 Node 处理

构建源为 [NeroNet v2.3.0 正式发布](https://github.com/RinkaSK/NeroNet/releases/tag/v2.3.0)。HTTPS 下载、失败重试和固定 SHA-256 校验继续启用：

| 发布文件 | SHA-256 |
| --- | --- |
| `NeroNet-2.3.0-linux-x64-with-node.tar.gz` | `af678923d90f5576f4900e2bf3267156c5fa753282c037fb5730e854ab572f8e` |
| `NeroNet-2.3.0-linux-arm64-with-node.tar.gz` | `4050c58f72f29d5b3e8436e15bf843f3b1667dcb121b8920fc64232a28db59b3` |
| `NeroNet-2.3.0-docker.zip` | `ae3c4c16d8e6f11f3366d9172e1c69a16f80d5cc8ffe93eee39a4fddf9ec5019` |
| `ffmpeg-lgpl-linux-x64.tar.gz` | `bcfbcac20f2c6c6babf27251eadabf17edbba3fb56c3d01c63af8e572df53761` |
| `ffmpeg-lgpl-linux-arm64.tar.gz` | `a81344de09174572dafc3725f7043bc98046e19995544df601f934e30537d345` |

先验证原始归档及官方完整文件清单，再保存 `SHA256SUMS.upstream.txt`；剥离符号后，只更新本地 `SHA256SUMS.txt` 的 Node 一项。`build-info.json` 同时记录原始/处理后 Node SHA-256 和 strip 选项，然后重新运行官方完整检查。保留的上游清单用于来源追溯，不将修改后的 Node 冒充原始文件。

官方 supervisor 入口仅调整 VNC 和已有 QQ 额外参数透传；终端二维码辅助保留。构建时断言预期 VNC 段存在且处理后无 VNC/5900/6080 残留，并执行 bash 语法校验。构建脚本实际检查最终镜像没有 x11vnc/libvncclient/libvncserver 包。

## 数据卷升级与权限

启动先校验不可变 native 发行清单（2.3.0 控制 ABI 9），逐个原子替换需要更新的组件、修正执行权限、最后发布 manifest，保留用户缓存与其他文件；相同内容和权限重入复制 0 个。路径越界、目录符号链接、来源校验失败会阻止启动。

本轮隔离启动发现并修复上轮迁移器的兼容问题：额外 `.neronet-release.json` 会被官方严格 native 文件检查拒绝。新标记采用允许的 `.neronet-release.log`，旧标记只有在严格识别为本项目的三个字段时才迁移；其他文件报错并保留。构建脚本会实际运行迁移后再以 UID 1000 调用官方完整性检查，确认 `passed` 与 `nativeBuildMatched`。

入口 root 只负责发行组件和挂载点初始化，随后 `setpriv` 永久切至非零 UID/GID（默认 1000），清空附加组和能力。不会对生产数据卷递归 chown；显式非 root 启动须预先保证旧卷可写。历史 native/QQ 卷沿用现有迁移机制。

## 验证

早期无 VNC 版本的主机回归通过 **23/23**，覆盖 QQ 引导、native 迁移、日志轮转及旧 VNC 日志忽略、网页鉴权、二维码刷新、媒体消息、缓存和反向事件。全部使用临时目录/本地测试服务，无生产消息。

```bash
node --test tests/*.test.mjs
bash -n scripts/build.sh
sh -n scripts/entrypoint-web.sh
docker compose config --quiet
git diff --check

# amd64 基本镜像：neronet:2.3.0-linux-amd64
PLATFORM=linux/amd64 ./scripts/build.sh

# arm64 基本镜像：neronet:2.3.0-linux-arm64；QQ 需在真实 arm64 主机上验证
PLATFORM=linux/arm64 ./scripts/build.sh

# amd64 中间层：neronet:2.3.0-linux-amd64-runtime-base
PLATFORM=linux/amd64 BUILD_TARGET=runtime-base ./scripts/build.sh

# 可选完整媒体版本：neronet:2.3.0-linux-amd64-distribution
PLATFORM=linux/amd64 FFMPEG_VARIANT=distribution ./scripts/build.sh
```

早期无 VNC 隔离验收使用过短架构标签和镜像 ID `sha256:42945220daceed746b83f8b7765d37ed1983c4fec909cf3ef9feb2b25a6c9466`；这份报告保留为历史记录，不代表当前标签的最新镜像。当前源码构建结果以 [双架构构建报告](../artifacts/image-build-result.json) 为准。

- 构建成功，版本 2.3.0/amd64；Node SHA-256 与处理后清单一致，原始清单保留；最终包列表无 VNC/noVNC/websockify/binutils。
- 迁移实际发行组件后，UID 1000 的官方完整性检查通过，native ABI 9；新增兼容标记回归通过。
- 容器为 healthy，网页、supervisor、Xvfb、QQ 全以 UID 1000 运行；真实 QQ 多进程加载 `neronet_live_binding.so`，本地登录代理 `/state` 可达，状态为未登录。
- 网页健康、鉴权、静态资源和 5099 控制台 HTTP 检查通过。远程桌面路由均 404，5900/6080 TCP 拒绝连接；即使传入旧 VNC 环境变量也不生成密码或 VNC 日志。
- 默认 FFmpeg 的 MP3→24kHz PCM、MPEG4 视频→JPEG 封面及 X11 抓屏全部 exit 0；原生 qrencode→zbarimg 编解码通过，中文 fontconfig 匹配 Noto Sans CJK SC Regular。
- 运行时图标目录 14,256 KiB（保留 Adwaita/hicolor），字体目录保持 41,948 KiB；测试期间未裁剪中文字体。

机器可读的镜像 ID、大小、校验和与验收结果见 [image-optimization-result.json](../artifacts/image-optimization-result.json)。验收结束后已停止临时容器（exit 0）并删除本轮专用 QQ 程序卷，未留下后台测试服务。

真实账号扫码登录、消息收发、arm64 真机和硬件编解码未测试。QQ CDN 下载成功路径本轮采用本地旧程序卷迁移代替，网络受限情形仍由启动器报告。此次早期验证仅针对本地构建。

## 镜像整理与双架构校验记录

2026-12-13 重新按规范标签格式构建本地镜像。当前上游仍为 [NeroNet v2.3.0](https://github.com/RinkaSK/NeroNet/releases/tag/v2.3.0)，本地构建结果如下：

| 标签 | 实际平台 | Docker Size（bytes） | 状态 |
| --- | --- | ---: | --- |
| `neronet:2.3.0-linux-amd64` | `linux/amd64` | 1,076,075,195 | 当前工作区重建；构建/原生完整性检查通过 |
| `neronet:2.3.0-linux-arm64` | `linux/arm64` | 1,088,706,596 | 当前工作区重建，QEMU 构建校验通过；QQ 真机未验收 |
| `neronet:2.2.2` | `linux/amd64` | 2,611,618,860 | 历史 2.2.2 镜像标签 |

历史短架构别名只保留在早期验证报告中。构建脚本为两个平台分别生成独立标签，Compose 默认使用多架构标签。

两个镜像都在无网络、只读根文件系统和独立 tmpfs 中执行校验，未挂载生产数据卷。实际运行的 Node 架构、上游归档 SHA-256、剥离后的 Node 校验和均与对应发行信息一致；UID 1000 可读取全部网页资源；迁移到空 native 目录后，官方 `check` 返回 `passed=true`、`nativeBuildMatched=true`，控制 ABI 为 9；FFmpeg 可执行，VNC/noVNC/websockify/binutils 包及 VNC 入口不存在，也未暴露 5900/6080。此处绕过正常启动入口，不启动 QQ，不代表 ARM 真机登录或消息收发已通过。

历史验收时构建脚本语法、Compose amd64/arm64 标签、上游完整性与只读隔离检查通过。当前工作区另行运行 Node 回归 32/32、Chromium UI mock 27/27。镜像内部的构建标识与外部标签是不同字段；正式版本以镜像清单和上游版本为准。

历史双架构隔离检查见 [image-platform-validation.json](../artifacts/image-platform-validation.json)；历史镜像大小报告见 [image-optimization-result.json](../artifacts/image-optimization-result.json)。含本地容器 ID、PID 和卷路径的清理快照不纳入公开仓库。当前发布状态见[GHCR 发布与校验](#ghcr-发布与校验)。
