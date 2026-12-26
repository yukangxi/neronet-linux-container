# NeroNet Linux 容器镜像（网页登录辅助）

本镜像基于 [NeroNet v2.3.3](https://github.com/RinkaSK/NeroNet/releases/tag/v2.3.3)，提供网页扫码登录、账号密码登录、消息收发与 NeroNet 原生控制台。支持 `linux/amd64` 和 `linux/arm64`。

[快速开始](#快速开始) · [镜像离线包](res/2.3.3/README.md) · [QQ 安装说明](docs/qq-manual-install.md) · [2.3.3 更新说明](docs/CHANGELOG-2.3.3.md) · [文档目录](docs/README.md) · [反向代理](docs/reverse-proxy.md)

> 本镜像只是 NeroNet 的容器封装与网页辅助层。NeroNet 本体、QQ 客户端、OneBot / Satori 协议实现均未改动；OneBot 服务端、accessToken、消息接入与外部客户端配置仍由 NeroNet 自带控制台（`5099`）负责。

## 部署形态

- 容器内 `5099` 端口为 NeroNet 原生控制台，使用从站点根开始的绝对路径，建议挂在域名根路径 `/` 或独立主机名。
- 容器内 `8080` 端口为本项目自研网页，可挂在 `/QQ/` 子路径；`/QQ`、`/qq`、`/qq/` 会 301 到 `/QQ/`。
- 通常只需将网页与控制台端口映射到宿主机 loopback 或内网，由反向代理提供 HTTPS 访问。
- 反向代理、WebSocket / SSE、上传与 Cookie 路径示例见 [反向代理说明](docs/reverse-proxy.md)。

## 主要功能

- **网页完成 QQ 登录**：手机 QQ 扫码、账号密码、本机记录一键登录均可在浏览器完成；人机验证与新设备确认也在页面上完成。
- **自动登录保护**：检测到 QQ 本机有登录记录且尚未登录时停止申请二维码，避免自动登录重启后 QQ 进入崩溃重启循环；登录页可显示自动登录状态，并在需要扫码时「清除记录并扫码」。
- **网页首次安装 QQ**：容器启动时自动下载、校验并安装 QQ。腾讯下载源不可用时，登录网页后可手动下载当前架构官方 `.deb` 并上传安装，页面显示进度、校验与失败重试。QQ 下载网络预算 10 分钟，安装锁等待 5 分钟，网页上传安装包的 HTTP 请求超时 20 分钟。
- **消息工作台**：登录后可查看群聊 / 好友与会话、发送消息、处理图片、表情、语音、视频、文件与合并转发；支持 OneBot 11、OneBot 12、Satori 的网页连接配置。
- **群聊辅助**：群头像通过 QQ 群头像接口读取并缓存；群主 / 管理员可按 NeroNet 当前开放的动作权限在会话详情里禁言、解除禁言、移出成员、设置 / 取消管理员，并可撤回其他成员消息。有效动作受上游 `group-admin` 权限控制。
- **8 套主题**：保留原有亮色 / 暗色，新增亮色「海盐 / 暖霞 / 紫藤」与暗色「深海 / 暮色 / 夜紫」。顶部「外观」按亮 / 暗配对切换，设置页可选择并保存到当前浏览器。
- **界面优化**：聊天图片、动态表情、QQ 系统表情与输入框预览尺寸统一优化；每个位置只保留一个头像框；已移除毛玻璃设置与全部 `backdrop-filter` 效果。
- **访问密码保护**：页面自带密码登录（scrypt 哈希 + HMAC 签名 Cookie），首次启动自动生成；初始密码写入 `/data/webui-initial-password.txt` 并打印在首次日志中，登录后可在「设置」中查看或修改。
- **日志集中**：网页服务、登录代理与上游 NeroNet / QQ 日志统一输出到 Docker 标准输出，无需在多个文件间切换。
- **自包含**：网页服务随容器启动，不需要宿主机辅助进程或 Docker Socket 权限；容器内保留 QQ 所需的 Xvfb、原生扫码与截图工具。

## 界面预览

![NeroNet 网页扫码登录界面](artifacts/ui-validation/login-1280-light.png)

![NeroNet 消息工作台](artifacts/ui-validation/chat-1280-light.png)

更多主题与视口截图见 [UI 验证记录](docs/ui-validation.md)。

## 快速开始

Docker 会根据宿主机架构自动选择 amd64 或 arm64 镜像。以下示例只监听宿主机本地地址；远程访问请使用受保护的 HTTPS 反向代理或 SSH 隧道。

### Docker Compose

```bash
docker compose pull neronet
docker compose up -d neronet
docker compose logs --tail 100 -f neronet
```

`docker-compose.yml` 默认使用 `ghcr.io/yukangxi/neronet-linux-container:2.3.3`。本地构建时可设置 `NERONET_IMAGE` 覆盖。

### Docker Run

```bash
docker run -d --name neronet \
  --restart always \
  --shm-size 1g \
  -p 127.0.0.1:8080:8080 \
  -p 127.0.0.1:5099:5099 \
  -v neronet-data:/data \
  -v neronet-qq:/opt/QQ \
  -v neronet-native:/opt/neronet/NeroNet/native \
  ghcr.io/yukangxi/neronet-linux-container:2.3.3
```

### 首次登录与升级

1. 启动器先校验并安装 QQ，之后启动网页与 NeroNet。用 `docker logs --tail 100 -f neronet` 查看进度和首次访问密码。
2. 打开 `http://127.0.0.1:8080/`（或反向代理的 `/QQ/`），输入访问密码，用手机 QQ 扫码或账号密码登录。
3. 打开 `http://127.0.0.1:5099/`（或域名根路径）进入 NeroNet 控制台，配置 OneBot / 外部客户端接入。
4. 升级时保留三个挂载点：`/data`、`/opt/QQ`、`/opt/neronet/NeroNet/native`。

## 端口、路径与反向代理

| 容器端口 | 用途 | 说明 |
| --- | --- | --- |
| 8080 | 自研网页登录与消息工作台 | 扫码、账号登录、消息收发、QQ 安装包上传 |
| 5099 | NeroNet 原生控制台 | OneBot 服务端、accessToken、外部客户端接入 |
| 3000 | OneBot 11 HTTP（容器内） | 默认供网页与控制台使用，一般不映射 |
| 3001 | OneBot 11 WebSocket（容器内） | 同上 |

自研网页支持挂载在 `/QQ/` 子路径：Nginx 使用 `proxy_pass http://127.0.0.1:8080/;` 剥离前缀，并设置 `X-Forwarded-Prefix /QQ/`。原生控制台使用绝对资源路径，建议放在域名根路径或独立主机名。

完整示例（含 WebSocket、SSE、上传、Cookie 路径与 CDN 回源说明）见 [反向代理说明](docs/reverse-proxy.md)。

> 网页有访问密码，但请勿在没有 HTTPS 的情况下直接暴露到公网。

## 日志

```bash
docker logs -f --tail 200 neronet
```

每行格式为「ISO8601 时间 内容」，包括启动横幅、数据目录与端口、网页服务、QQ 安装进度、登录代理与上游 NeroNet / QQ 输出。数据卷中的 `.neronet-login/agent.log`、`bot/qq-output.log`、`bot/logs/neronet-<日期>.log`、`qq-web.log`、`xvfb.log` 等也会转发到容器日志。

首次启动可通过 `docker logs neronet | grep 访问密码` 获取网页访问密码。密码文件为 `/data/webui-initial-password.txt`（权限 600）；修改密码后该文件自动删除。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QQ_VERSION` | `3.2.36` | 必须与镜像内清单 [qq-versions.json](qq-versions.json) 一致 |
| `QQ_DEB_CACHE_DIR` | `/data/qq-cache` | 手动上传 deb 的缓存目录，多个目录用 `:` 分隔 |
| `NERONET_UID` / `NERONET_GID` | `1000` / `1000` | 入口完成初始化后的运行用户与组 |
| `QQ_WEB_PASSWORD` | 空 | 首次启动时用此值作为网页访问密码；不设则随机生成并打印 |
| `QQ_WEB_PORT` | `8080` | 网页服务端口 |
| `QQ_TOKEN` | 空 | 覆盖 OneBot accessToken；默认读取 `/data/bot/config/onebot_<QQ号>.json` |
| `QQ_OB_URL` | `http://127.0.0.1:3000` | 正向连接时网页使用的 OneBot HTTP 地址（页面可改） |
| `QQ_OB_REVERSE_HOST` | `127.0.0.1` | 反向连接监听地址 |
| `QQ_OB_REVERSE_PORT` | `3002` | 反向连接监听端口 |
| `QQ_OB_CONFIG` | `/data/qq-web-onebot.json` | 连接方式配置文件 |
| `NERONET_QQ_EXTRA_ARGS` | 空 | 追加给 QQ 进程的启动参数（空格分隔） |

## 网页消息连接

默认使用同容器内 OneBot 11 HTTP 服务 `http://127.0.0.1:3000`。接入 OneBot 12 或 Satori 时，需要已有对应协议服务。网页连接设置只影响网页收发消息，不改变 5099 控制台提供的协议。

- 支持 OneBot 11 / 12 与 Satori 的正向 / 反向 HTTP(S) 与 WS(S)，具体见「设置 → 消息连接」。
- 同容器反向 WS：OneBot 11 反向 WebSocket 监听 `127.0.0.1:3002`，在 5099 控制台添加 `ws://127.0.0.1:3002/` 并配置相同令牌。
- 跨容器或公网访问时请使用正确可达地址、TLS 与访问令牌；配置文件保存在 `/data/qq-web-onebot.json`（权限 600）。

### 网页可访问但无法获取二维码

先查看 `/data/bot/startup-result.json`。`login-wait` 表示正在等待登录；若出现 `attach-failed`、`NERONET_NATIVE_CLOSED`、`retry: manual`，说明 QQ 已退出且自动重试暂停，请检查容器日志与 `/data/bot/supervisor-metadata.jsonl`。需要排查 QQ 用户配置时，先停止 QQ 并备份 `/data/home/.config/QQ`，再使用空白配置重试。

### 网页访问密码

访问密码保存在 `/data/qq-web-auth.json`（权限 600）。初始密码文件为 `/data/webui-initial-password.txt`。忘记密码时删除 `/data/qq-web-auth.json` 并重启容器，会按 `QQ_WEB_PASSWORD` 重新生成密码。

## 镜像、离线包与校验

- GHCR 多架构：`ghcr.io/yukangxi/neronet-linux-container:2.3.3`、`:latest`
- 单架构：`:2.3.3-linux-amd64`、`:2.3.3-linux-arm64`
- GitHub Release：[v2.3.3](https://github.com/yukangxi/neronet-linux-container/releases/tag/v2.3.3)
  - `neronet-2.3.3-linux-amd64.tar.gz`（SHA-256 `2eea8794b93de956a48f4629a1538f2630d3b60f2fd528e9b7d70838a2bc330b`）
  - `neronet-2.3.3-linux-arm64.tar.gz`（SHA-256 `9b2e2a2beeecc66fa477c511814f51c964dd16ccd15c314da9476a5938c72b37`）
  - `SHA256SUMS.txt`
- 离线包说明见 [res/2.3.3/README.md](res/2.3.3/README.md)。导入后镜像标签为 `neronet:2.3.3-qq-web-linux-amd64` 或 `neronet:2.3.3-qq-web-linux-arm64`。

## 从源码构建

当前构建以 `ubuntu:24.04` 为基础，下载上游 NeroNet 2.3.3 官方发行包并校验固定 SHA-256；镜像不打包 QQ 客户端，容器启动时按可信清单下载、校验并安装到 `/opt/QQ` 持久化卷。

```bash
git clone https://github.com/yukangxi/neronet-linux-container.git
cd neronet-linux-container
./scripts/build.sh
```

脚本默认 `VERSION=2.3.3`、`BASE_IMAGE=ubuntu:24.04`，默认跟随 Docker 服务端架构：

| `PLATFORM` | 默认标签 |
| --- | --- |
| `linux/amd64` | `neronet:2.3.3-linux-amd64` |
| `linux/arm64` | `neronet:2.3.3-linux-arm64` |

显式选择平台：

```bash
PLATFORM=linux/amd64 ./scripts/build.sh
PLATFORM=linux/arm64 ./scripts/build.sh
```

默认使用上游 LGPL FFmpeg；需要 Ubuntu 发行版 FFmpeg / ffprobe 时可选 `FFMPEG_VARIANT=distribution`，中间目标可选 `BUILD_TARGET=runtime-base`，标签会自动追加对应后缀。

> arm64 镜像已构建并上传到 GHCR / Release，但按本次发布要求未执行完整的 arm64 真机功能测试；在真实 arm64 机器上使用前建议完成登录与消息收发验收。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `Dockerfile` | Ubuntu + 已校验上游发行包的构建文件 |
| `overlay/` | 注入容器的登录增强、自动登录保护与钩子代码 |
| `webui/` | 自研网页登录服务、消息工作台与自动化测试页面 |
| `scripts/` | 构建、启动、QQ 安装与日志脚本 |
| `tests/` | Node.js 回归与浏览器 mock 验证 |
| `docs/` | 更新记录、安装、反代、验证与许可文档 |
| `artifacts/` | 测试报告与 UI 截图（构建镜像时排除） |
| `res/` | 镜像离线包与 QQ 安装包说明 |
| `docker-compose.yml` | Compose 部署示例 |
| `LICENSE`、`docs/LICENSE.zh-CN.md` | 上游许可证原文与中文参考译文 |

## 工作原理（简述）

1. 容器启动时，钩子随 QQ 主进程加载，启动本地登录代理（unix socket，仅容器内可达）。
2. 网页服务把登录请求转给登录代理，代理按 QQ 官方客户端方式向腾讯请求登录 / 验证；密码只在浏览器本地计算摘要后上传，代理不在磁盘保存明文密码。
3. 验证二维码与登录结果通过接口回传网页，登录成功后自动进入消息工作台。
4. 登录后 QQ 与 OneBot 的运行、协议端配置仍由 NeroNet 上游逻辑（5099 控制台）负责；网页里的会话视图通过所选适配器收发消息。

## 验证

- Node 回归：`node --test tests/*.test.mjs`，**43/43 通过**。
- 浏览器回归：`node tests/ui-browser.mjs`，**33/33 通过**，页面 JavaScript 错误 0；覆盖 8 套主题、群头像、群主 / 管理员、自动登录、图片表情尺寸、毛玻璃移除与多视口布局。
- 详细说明见 [Web UI 验证记录](docs/ui-validation.md) 与 [浏览器报告](artifacts/ui-validation/report.json)。

## 许可与合规

- 本项目是 [NeroNet](https://github.com/RinkaSK/NeroNet) 的下游修改版本，按上游 **PolyForm Noncommercial License 1.0.0** 发布，**仅限非商业用途**。
- 许可证全文见 [LICENSE](LICENSE)，中文参考译文见 [docs/LICENSE.zh-CN.md](docs/LICENSE.zh-CN.md)；两者不一致时以英文原文为准。
- 保留上游声明：**Required Notice: Copyright 2026 NeroNet 项目组**。
- 再分发本镜像或修改版时，必须随附许可证全文或其链接，并保留上述声明。
- 本仓库不包含账号、密码、令牌、Cookie 或聊天数据；容器登录态只存在于使用者的 `/data` 卷中。
- 本项目与腾讯公司、NeroNet 上游作者无隶属或背书关系。使用本镜像登录 QQ 需自行承担账号风险并遵守腾讯服务条款与当地法律法规。

## 已知限制

- arm64 镜像已构建并推送，但尚未完成真实 arm64 机器上的 QQ 登录 / 消息收发验收。
- 协议端配置、OneBot 接入与 AstrBot 等外部客户端对接仍通过上游控制台（5099）完成，本镜像未替代该流程。
- 上游版本更新后需要重新固定发行包版本与 SHA-256 并重建镜像。
- 若通过 CDN / 边缘代理访问，超时、上传大小等限制由所用服务控制；上传大体积 QQ 安装包前请确认限制，或改用源站本机 / 局域网入口。
