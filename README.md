# NeroNet Linux 容器镜像（网页登录辅助）

本镜像基于 [NeroNet v2.3.1](https://github.com/RinkaSK/NeroNet/releases/tag/v2.3.1)，提供网页扫码登录、账号密码登录和消息收发。支持 Linux amd64 和 arm64。

[快速开始](#快速开始) · [镜像离线包](res/2.3.1/README.md) · [QQ 首次安装与网页上传](docs/qq-manual-install.md) · [QQ 离线包](res/qq/README.md) · [2.3.1 更新说明](docs/CHANGELOG-2.3.1.md) · [文档目录](docs/README.md) · [镜像校验](docs/image-optimization.md#ghcr-发布与校验)

NeroNet 本体、QQ 客户端、OneBot 实现均未改动。**协议端仍由 NeroNet 自带控制台（容器 5099）负责**——
OneBot 服务端、accessToken、消息接入、与 AstrBot 等客户端的对接，都在那个控制台里配置；
本镜像不替代、也不改动这套流程。网页端口（8080）提供登录和消息工作台。

| 项 | 内容 |
| --- | --- |
| 上游项目 | <https://github.com/RinkaSK/NeroNet> |
| 本地构建标签 | amd64：`neronet:2.3.1-linux-amd64`<br>arm64：`neronet:2.3.1-linux-arm64`；由源码构建脚本生成 |
| [已发布 GHCR 镜像](https://github.com/yukangxi/neronet-linux-container/pkgs/container/neronet-linux-container) | 多架构 `ghcr.io/yukangxi/neronet-linux-container:2.3.1`，滚动标签 `latest` 也指向 2.3.1；单架构 `2.3.1-linux-amd64`、`2.3.1-linux-arm64`。旧版多架构 `2.3.0` 标签仍可用 |
| 历史 GHCR 镜像 | amd64：`ghcr.io/yukangxi/neronet-linux-container:2.2.2`<br>arm64：`ghcr.io/yukangxi/neronet-linux-container:2.2.2-arm64`；均为历史 2.2.2 版本 |
| 版本说明 | 每个版本一份更新记录，见下方「版本更新记录」 |
| 支持平台 | `linux/amd64` → 标签后缀 `-linux-amd64`；`linux/arm64` → 标签后缀 `-linux-arm64`。均为 64 位，不提供 32 位镜像（arm64 QQ 需在真实 arm64 机器上验证，见「已知限制」） |
| 许可证 | PolyForm Noncommercial License 1.0.0，**仅限非商业用途**，详见下文「许可与合规」 |

## 版本更新记录

| 版本 | 主要变化 | 更新说明 |
| --- | --- | --- |
| 2.3.1 | 升级 NeroNet；固定官方发行摘要；QQ 下载、安装与容量进度统一显示 MB | [2.3.1 更新说明](docs/CHANGELOG-2.3.1.md) |
| 2.3.0 | 上游升级、镜像瘦身并移除 VNC；QQ 启动时校验安装、支持离线包缓存；新版消息工作台与日志转发 | [2.3.0 更新说明](docs/CHANGELOG-2.3.0.md) |
| 2.2.2 | 升级上游 2.2.2；人机验证在页面内完成；新增一键登录、设置面板、深色主题；修复 QQ 反复重启；**新增 `linux/arm64` 镜像** | [2.2.2 更新说明](docs/CHANGELOG-2.2.2.md) |
| 2.2.0 | 升级上游 2.2.0；网页可选择正向 / 反向 OneBot 连接；容器日志只保留首次网页密码 | [2.2.0 更新说明](docs/CHANGELOG-2.2.0.md) |
| 2.1.2 | 首个公开版本：NeroNet v2.1.2 + QQ + 虚拟显示一体化，网页扫码登录 | [2.1.2 更新说明](docs/CHANGELOG-2.1.2.md) |

## 主要功能

- **网页完成 QQ 登录**：手机 QQ 扫码、账号密码、本机记录一键登录都在浏览器里完成；
  人机验证与新设备确认同样在页面上完成，验证通过后自动继续登录。
- **网页首次安装 QQ**：容器启动时先提供登录页，再自动安装 QQ。腾讯下载源不可用时，网页登录后可下载当前架构的官方 .deb 并上传；页面显示进度、校验和安装状态，失败后可重试。当前官方链接没有可用的文件大小与 SHA-256 清单，安装器会核对包名、版本系列、架构和 Debian 元数据，并计算实际文件摘要。
- **访问密码保护**：页面自带密码登录（scrypt 哈希 + HMAC 签名 Cookie），首次启动自动生成。
  初始密码写在 `/data/webui-initial-password.txt`，登录进入聊天界面后可在右上角「设置」里查看、修改；改过密码后该文件自动删除。
  **首次启动会在 `docker logs` 中输出网页访问密码**；首次登录前，网页访问页面也会显示初始密码提示，登录成功后提示消失。
- **设置面板**：改访问密码、查看初始密码与控制台初始密码、改网页端口（1024–65535，改前探测占用）。
- **亮色 / 暗色主题**：默认亮色。点击导航栏的「外观」切换，或在「设置 → 外观」中选择，浏览器会记住你的选择。
- **控制台初始密码**：上游 5099 控制台首次启动时，容器会为它生成初始密码并交给上游，
  同时写到 `/data/neronet-console-initial-password.txt`，登录后在「设置」里可查看；
  控制台密码改过或非首次登录时不再显示（文件会被自动删除）。
- **网页消息连接**支持 OneBot 11、OneBot 12 和 Satori。详见[协议与传输方式](#网页消息连接)。
- **镜像自包含**：网页服务随容器一起启动，不需要宿主机再跑辅助进程或给 Docker Socket 权限。
- **容器内虚拟显示**：保留 QQ 必需的 Xvfb、原生扫码与桌面截图工具，无需宿主机提供图形桌面。

登录成功后，页面可以顺手看看群/好友和会话、发消息，但这只是登录后的**辅助视图**；
协议端口、消息格式、外部客户端接入等，仍请到 5099 控制台按上游说明配置。

## 界面预览

![NeroNet 网页扫码登录界面](artifacts/ui-validation/login-1280-light.png)

![NeroNet 消息工作台](artifacts/ui-validation/chat-1280-light.png)

截图与浏览器验证记录见 [UI 验证说明](docs/ui-validation.md)。

## 快速开始

Docker 会为当前主机自动选择 amd64 或 arm64 镜像。请从以下两种方式中任选一种。两种示例均仅监听宿主机本地地址。远程访问请使用 SSH 端口转发或受保护的 HTTPS 反向代理。

### 方式一 · Docker Compose

在 [docker-compose.yml](docker-compose.yml) 所在目录执行以下命令。现有 Compose 部署升级前请备份数据卷，沿用原项目目录、项目名和卷名。

GHCR 已发布 2.3.1 多架构镜像，上面的 `pull` 命令可直接使用；Docker 会自动选择 amd64 或 arm64。若使用本地默认构建标签，可运行 `NERONET_IMAGE=neronet:2.3.1-linux-amd64 docker compose up -d --pull never neronet`；arm64 使用 `neronet:2.3.1-linux-arm64`。

```bash
docker compose pull neronet
docker compose up -d neronet
docker compose logs --tail 100 -f neronet
```

### 方式二 · Docker Run

若使用[本地构建](#从源码构建)，将最后一行换成 `neronet:2.3.1-linux-amd64` 或 `neronet:2.3.1-linux-arm64`。

```bash
docker run -d --name neronet \
  --restart always \
  --shm-size 1g \
  -p 127.0.0.1:8080:8080 \
  -p 127.0.0.1:5099:5099 \
  -v neronet-data:/data \
  -v neronet-qq:/opt/QQ \
  -v neronet-native:/opt/neronet/NeroNet/native \
  ghcr.io/yukangxi/neronet-linux-container:2.3.1
```

### 首次登录与升级

1. 启动器先校验并安装 QQ，完成后才启动网页。用 `docker logs --tail 100 -f neronet` 查看进度和首次访问密码。**下载超时或返回 403 时，按 [QQ 手动安装指南](docs/qq-manual-install.md) 上传官方 deb**。
2. 在 Docker 主机或已建立端口转发的电脑上打开 `http://127.0.0.1:8080/`，输入访问密码，用手机 QQ 扫码或账号密码登录。首次登录后请修改初始密码，避免分享原始日志。
3. 打开 `http://127.0.0.1:5099/` 进入 NeroNet 控制台，配置 OneBot 和外部客户端接入。

升级时保留三个挂载点。`/data` 存放登录态、配置和下载缓存，`/opt/QQ` 存放 QQ 程序，`/opt/neronet/NeroNet/native` 存放原生组件。Compose 和 `docker run` 示例的卷名可能不同，切换部署方式前请核对原容器的挂载。

## 端口说明（反向代理 / 隧道必看）

| 容器端口 | 用途 | 是否必须映射 | 说明 |
| --- | --- | --- | --- |
| **8080** | **网页登录和消息工作台** | 浏览器访问时映射 | 扫码、账号登录、消息收发和网页连接设置 |
| **5099** | **NeroNet 自带控制台** | **要用 OneBot / 对接 AstrBot 就要映射** | OneBot 服务端、accessToken、消息接入都在这里配置（上游原有功能） |
| 3000 | OneBot 11 HTTP | 一般不映射 | 容器内监听，供 8080 页面与控制台使用；要给外部客户端直连时再发布 |
| 3001 | OneBot 11 WebSocket | 一般不映射 | 同上 |

反代或隧道要**按用途分别指向**：网页登录指到 8080，控制台/协议端指到 5099。
把 8080 反代出去只解决了登录，不等于协议端就绪。

反向代理示例（Nginx，注意放行 WebSocket 与上传体积）：

```nginx
server {
    listen 443 ssl http2;
    server_name qq.example.com;

    # 证书略
    # 网页登录
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        client_max_body_size 20m;
    }
}
```

控制台（5099）保留在域名根路径；上游控制台不支持路径前缀。网页端口 8080 可由 Nginx 挂在 `/qq/`，示例和 yu/sui 的实际映射见[反代说明](docs/reverse-proxy.md)。

> 网页有访问密码，但**不要在没有 HTTPS 的情况下直接暴露到公网**；用隧道或反代时请一并配置 HTTPS。

## 日志

`docker logs` 收全部运行日志，一个入口就能看全：

```bash
docker logs -f --tail 200 neronet
```

每行统一为「ISO8601 时间 内容」，不加任何来源标签，包括启动横幅、数据目录与端口、
网页服务 pid 与就绪地址，以及上游 NeroNet / QQ 的原始输出。

数据卷里由进程写文件的日志也一并转发进容器日志：登录代理 `.neronet-login/agent.log`、
`boot.log`、钩子异常 `hook-error.log`、QQ 原始输出 `bot/qq-output.log`、
`bot/logs/neronet-<日期>.log`、`bot/supervisor-*.out.log|*.err.log`、`qq-console.log`、
`qq-web.log`、`xvfb.log`。原文件仍在数据卷内，需要时可直接查看。

**首次启动**会在日志里打印网页访问密码，第一次登录直接取用：

```bash
docker logs neronet | grep 访问密码
```

密码同时保存在 `/data/webui-initial-password.txt`（600），页面「设置」里可查看与修改，
改过密码后该文件自动删除。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QQ_VERSION` | `3.2.36` | 必须与镜像内的 [QQ 清单](qq-versions.json) 版本字段一致；当前锁定 3.2.36 系列 |
| `QQ_DEB_CACHE_DIR` | `/data/qq-cache` | [手动上传 deb](docs/qq-manual-install.md) 的缓存目录。多个目录用 `:` 分隔 |
| `NERONET_UID` / `NERONET_GID` | `1000` / `1000` | 入口完成初始化后的运行用户和组，需有权读写持久化数据 |
| `QQ_WEB_PASSWORD` | 空 | 首次启动时用来生成访问密码；不设则随机生成，并打印在首次容器日志里、同时写入 `/data/webui-initial-password.txt` |
| `QQ_WEB_PORT` | `8080` | 网页服务端口 |
| `QQ_TOKEN` | 空 | 覆盖 OneBot accessToken；默认自动读取 `/data/bot/config/onebot_<QQ号>.json` |
| `QQ_OB_URL` | `http://127.0.0.1:3000` | 正向连接时网页调用的 OneBot HTTP 地址（页面里可改） |
| `QQ_OB_REVERSE_HOST` | `127.0.0.1` | 反向连接时的监听地址（页面里可改） |
| `QQ_OB_REVERSE_PORT` | `3002` | 反向连接时的监听端口（页面里可改） |
| `QQ_OB_CONFIG` | `/data/qq-web-onebot.json` | 连接方式配置文件 |
| `NERONET_QQ_EXTRA_ARGS` | 空 | 追加给 QQ 进程的启动参数（空格分隔），默认不追加；排查渲染问题时使用 |

## 网页消息连接

在「设置」中选择一个协议与连接方式。默认使用同容器的 OneBot 11 HTTP 服务 `http://127.0.0.1:3000`。如果要接入 OneBot 12 或 Satori，需要已有相应协议的服务。这里的选择只影响网页如何收发消息，不会改变 5099 控制台提供的协议。

| 连接方式 | OneBot 11 / 12 | Satori |
| --- | --- | --- |
| 正向 HTTP(S) | 网页服务调用动作接口 | 调用 HTTP API |
| 正向 WS(S) | 客户端连接支持动作与事件的 WS 端点 | 从 WS 接收事件，通过同站 HTTP API 调用动作 |
| 反向 HTTP(S) | 接收事件推送，另填正向 HTTP 动作地址 | 接收 Webhook，另填 HTTP API 地址 |
| 反向 WS(S) | 上游连接到网页服务，收发动作和事件 | 不适用，选正向 WS 或 Webhook |

- **同容器反向 WS**。选择 OneBot 11 反向 WebSocket，监听 `127.0.0.1:3002`，路径 `/`，填写令牌并保存。在 5099 控制台的反向 WebSocket 设置里添加 `ws://127.0.0.1:3002/`，使用相同令牌。
- **跨容器连接**。使用对端可达的服务名或地址。若监听全部网卡，应配置验证令牌并限制访问范围。OneBot 11 的 HTTP 上报密钥对应签名校验，与动作接口令牌分开设置。
- **TLS**。正向连接使用 `https://` 或 `wss://`。反向监听启用 TLS 时，将 PEM 证书和私钥只读挂载到容器，填写容器内的绝对路径。
- **协议差异**。Satori 填服务根地址或 `/v1`，WS 事件路径由网页自动补全。多个账号共用服务时请明确指定平台和账号。历史消息、媒体等功能取决于服务端提供的动作。

配置保存在 `/data/qq-web-onebot.json`（权限 600）。

### 网页可访问但无法获取二维码

Docker 健康状态仅说明网页服务可以响应。先查看 `/data/bot/startup-result.json`。`login-wait` 表示正在等待登录。如果同时出现 `attach-failed`、`NERONET_NATIVE_CLOSED` 和 `retry: manual`，说明 QQ 已退出且自动重试已暂停。请检查 `/data/bot/supervisor-metadata.jsonl` 与容器日志。若需排查 QQ 用户配置，请先停止 QQ 并备份 `/data/home/.config/QQ`，再用空白配置重试。重新登录前保留原目录，避免丢失本地记录。

### 网页访问密码

访问密码保存在 `/data/qq-web-auth.json`（权限 600）。初始密码写在 `/data/webui-initial-password.txt`，
登录后在聊天界面右上角「设置」里可查看初始密码、改密码，改密成功后该文件自动删除。
忘记密码时删掉 `qq-web-auth.json` 重启容器，会按 `QQ_WEB_PASSWORD` 重新生成并重新写出初始密码文件。

## 从源码构建

当前构建以 `ubuntu:24.04` 为基础，下载上游 NeroNet 2.3.1 官方发行包并校验固定 SHA-256，
无需提前构建 NeroNet 基础镜像或准备 QQ 安装包。镜像不打包 QQ 客户端；容器启动时按可信清单下载、校验并安装到 `/opt/QQ` 持久化卷。

```bash
git clone https://github.com/yukangxi/neronet-linux-container.git
cd neronet-linux-container
./scripts/build.sh
```

脚本默认 `VERSION=2.3.1`、`BASE_IMAGE=ubuntu:24.04`；`PLATFORM` 默认跟随 Docker 服务端架构。
未指定 `IMAGE` 时，脚本按平台自动命名：

| `PLATFORM` | 基本镜像默认标签 |
| --- | --- |
| `linux/amd64` | `neronet:2.3.1-linux-amd64` |
| `linux/arm64` | `neronet:2.3.1-linux-arm64` |

已完成构建与隔离完整性校验的 2.3.0 基本镜像，amd64 为 1,076,075,195 字节，arm64 为 1,088,706,596 字节（Docker inspect 口径）。2.3.1 的构建结果与 QQ 测试卷验证见本次更新记录。arm64 QQ 真机登录仍待验收。详细历史校验见 [镜像优化与整理记录](docs/image-optimization.md#镜像整理与双架构校验记录)。

显式选择平台构建（每次生成对应架构的独立镜像）：

```bash
PLATFORM=linux/amd64 ./scripts/build.sh
PLATFORM=linux/arm64 ./scripts/build.sh
```

`linux-arm64` 使用 arm64 上游发行包和基础镜像构建。arm64 QQ 尚未完成真机验收，请在真实 arm64 机器上运行和验证；跨架构构建需要已配置的 Docker 模拟环境。

默认使用上游 LGPL FFmpeg。需要 Ubuntu 发行版的 FFmpeg/ffprobe 及其额外编码器时，可选完整媒体版本；中间 `runtime-base` 目标与完整媒体版本使用额外后缀，避免覆盖基本标签：

```bash
# amd64 中间层：neronet:2.3.1-linux-amd64-runtime-base
PLATFORM=linux/amd64 BUILD_TARGET=runtime-base ./scripts/build.sh

# amd64 完整媒体版本：neronet:2.3.1-linux-amd64-distribution
PLATFORM=linux/amd64 FFMPEG_VARIANT=distribution ./scripts/build.sh
```

`FFMPEG_VARIANT=distribution` 未显式指定 `IMAGE` 时，脚本自动追加 `-distribution`；同时选择 `runtime-base` 时为 `-runtime-base-distribution`。arm64 变体使用相同规则，将平台改为 `linux/arm64`、标签中的 `linux-amd64` 改为 `linux-arm64`。自定义 `IMAGE` 时也应保留架构与变体后缀。

Compose 默认使用 GHCR 多架构标签 `ghcr.io/yukangxi/neronet-linux-container:2.3.1`，Docker 会选择匹配的架构。若要运行本地构建标签，可设置 `NERONET_IMAGE=neronet:2.3.1-linux-amd64`（或在 arm64 上使用 `neronet:2.3.1-linux-arm64`）；使用 `docker compose config --images` 核对解析结果。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `Dockerfile` | 基于 Ubuntu 和已校验上游发行包的构建文件 |
| `overlay/` | 注入容器的登录增强与钩子（本项目自有代码） |
| `webui/` | 内置网页登录服务与页面（本项目自有代码） |
| `scripts/` | 构建与容器启动脚本 |
| `tests/` | Node.js 回归与浏览器 mock 验证 |
| `docs/CHANGELOG-<版本>.md` | 集中的版本更新说明（新增 / 修改 / 修复） |
| `docs/` | 安装、验证与维护指南 |
| `artifacts/` | 可公开的测试报告与 UI 截图；构建镜像时排除 |
| `res/2.3.1/` | NeroNet 2.3.1 amd64/arm64 镜像离线包说明、简短更新日志与校验值 |
| `res/qq/` | QQ 离线包校验元数据与下载说明；大型 deb 单独作为 Release asset 分发 |
| `docker-compose.yml` | 编排示例 |
| `LICENSE`、`docs/LICENSE.zh-CN.md` | 上游许可证原文与中文参考译文 |

## 工作原理（简述）

1. 容器启动时，钩子随 QQ 主进程加载，启动本地登录代理（unix socket，仅容器内可达）；
2. 网页服务把登录请求转给登录代理，代理按 QQ 官方客户端同样的方式向腾讯请求登录/验证；
3. 验证二维码与登录结果通过接口回传网页，页面轮询到成功后登录即完成；
4. 登录之后，QQ 与 OneBot 的运行、协议端配置仍走 NeroNet 上游逻辑（控制台 5099）；网页里的会话视图通过所选适配器收发消息。

登录代理不落盘账号密码：页面把密码在浏览器里算成 32 位校验值上传，代理只在内存中使用。

## 许可与合规

- 本项目是 [NeroNet](https://github.com/RinkaSK/NeroNet) 的**下游修改版本**，按上游的 **PolyForm Noncommercial License 1.0.0** 发布，**仅限非商业用途**。
- 许可证全文见 [`LICENSE`](LICENSE)，中文参考译文见 [`docs/LICENSE.zh-CN.md`](docs/LICENSE.zh-CN.md)；两者不一致时以英文原文为准。
- 按许可要求保留上游声明：**Required Notice: Copyright 2026 NeroNet 项目组**。
- 再分发本镜像或修改版时，必须随附许可证全文或其链接，并保留上面这行声明。
- 本项目 Git 源码和 Docker 镜像不内嵌 QQ、NeroNet 本体或其他第三方闭源二进制；容器按清单下载并验证 QQ。QQ amd64 离线包校验信息和 GitHub Release 下载状态见 [`res/qq/`](res/qq/README.md)；QQ 软件仍受腾讯适用许可约束，发布附件不代表本项目获得再分发授权。
- 本仓库**不包含**任何账号、密码、令牌、Cookie 或聊天数据；容器运行产生的登录态只存在于使用者自己的 `/data` 卷中。
- 本项目与腾讯公司、NeroNet 上游作者均无隶属或背书关系。使用本镜像登录 QQ 需自行承担账号风险，并遵守腾讯的服务条款与当地法律法规。
- 第三方组件（AstrBot、qq-bridge 等）按各自许可提供，与本项目无关。

## 已知限制

- 支持分别构建 `linux/amd64` 与 `linux/arm64` 镜像；**arm64 QQ 尚未完成真机验收，需在真实 arm64 机器上运行和验证**。
  历史 x86 宿主的 qemu 模拟测试中，镜像可构建、网页可访问，但 QQ 无法启动（缺 `ptrace`、GPU 进程失败、
  组件按进程内存映射校验构建标识不匹配）；模拟环境结果不代表 arm64 真机登录已通过。
- 协议端配置、OneBot 接入、与 AstrBot 等客户端对接仍在上游控制台（5099）完成，本镜像未做任何简化或替代。
- 容器内 OneBot 默认监听容器内网卡，未登录前网页会提示「暂时连不上 QQ」，登录成功后自动恢复。
- 上游版本更新后需要更新发行包版本及可信校验值并重新构建，本镜像不会自动跟随。
