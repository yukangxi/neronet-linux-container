# NeroNet Linux 容器镜像（网页登录辅助）

[NeroNet](https://github.com/RinkaSK/NeroNet) 的**下游二次发行镜像**：跟随上游构建，并在其上补网页登录。
版本号沿用上游，必要时追加下游修订号；每个版本的具体变化见下方「版本更新记录」，一版一份。

本镜像只补一件事：**把 QQ 登录从「必须在容器里点图形界面」搬到浏览器**，不用装 VNC 客户端，
手机扫码或填账号密码即可把 QQ 登进容器。

NeroNet 本体、QQ 客户端、OneBot 实现均未改动。**协议端仍由 NeroNet 自带控制台（容器 5099）负责**——
OneBot 服务端、accessToken、消息接入、与 AstrBot 等客户端的对接，都在那个控制台里配置；
本镜像不替代、也不改动这套流程。网页端口（8080）只是登录入口，不是「映射它就能用整套功能」。

| 项 | 内容 |
| --- | --- |
| 上游项目 | <https://github.com/RinkaSK/NeroNet> |
| 镜像地址 | amd64（含 `:latest`）：`ghcr.io/yukangxi/neronet-linux-container:2.2.2`<br>arm64：`ghcr.io/yukangxi/neronet-linux-container:2.2.2-arm64` |
| 版本说明 | 每个版本一份更新记录，见下方「版本更新记录」 |
| 支持平台 | `linux/amd64`、`linux/arm64`（arm64 镜像需在真实 arm64 机器上运行，见「已知限制」） |
| 许可证 | PolyForm Noncommercial License 1.0.0，**仅限非商业用途**，详见下文「许可与合规」 |

## 版本更新记录

| 版本 | 主要变化 | 更新说明 |
| --- | --- | --- |
| 2.2.2 | 升级上游 2.2.2；人机验证在页面内完成；新增一键登录、设置面板、深色主题；修复 QQ 反复重启；**新增 `linux/arm64` 镜像** | [CHANGELOG-2.2.2.md](CHANGELOG-2.2.2.md) |
| 2.2.0 | 升级上游 2.2.0；网页可选择正向 / 反向 OneBot 连接；容器日志只保留首次网页密码 | [CHANGELOG-2.2.0.md](CHANGELOG-2.2.0.md) |
| 2.1.2 | 首个公开版本：NeroNet v2.1.2 + QQ + 虚拟显示一体化，网页扫码登录 | [CHANGELOG-2.1.2.md](CHANGELOG-2.1.2.md) |

## 主要功能

- **网页完成 QQ 登录**：手机 QQ 扫码、账号密码、本机记录一键登录都在浏览器里完成，不依赖 VNC；
  人机验证与新设备确认同样在页面上完成，验证通过后自动继续登录。
- **访问密码保护**：页面自带密码登录（scrypt 哈希 + HMAC 签名 Cookie），首次启动自动生成。
  初始密码写在 `/data/webui-initial-password.txt`，登录进入聊天界面后可在右上角「设置」里查看、修改；改过密码后该文件自动删除。
  **首次生成的密码只在网页登录页面上显示**（登录成功后提示消失），不写 `docker logs` 或任何日志通道。
- **设置面板**：改访问密码、查看初始密码与控制台初始密码、改网页端口（1024–65535，改前探测占用）。
- **深色 / 浅色主题**：默认跟随系统，也可手动切换。
- **控制台初始密码**：上游 5099 控制台首次启动时，容器会为它生成初始密码并交给上游，
  同时写到 `/data/neronet-console-initial-password.txt`，登录后在「设置」里可查看；
  控制台密码改过或非首次登录时不再显示（文件会被自动删除）。
- **QQ 连接方式可配置**：正向 HTTP 与反向 WebSocket 两种，见下文「网页的 QQ 连接方式」。
- **镜像自包含**：网页服务随容器一起启动，不需要宿主机再跑辅助进程或给 Docker Socket 权限。

登录成功后，页面可以顺手看看群/好友和会话、发消息，但这只是登录后的**辅助视图**；
协议端口、消息格式、外部客户端接入等，仍请到 5099 控制台按上游说明配置。

## 快速开始

```bash
docker run -d --name neronet \
  --restart always \
  --shm-size 1g \
  -p 8080:8080 \
  -p 5099:5099 \
  -e QQ_WEB_PASSWORD='自己设一个访问密码' \
  -v neronet-data:/data \
  -v neronet-qq:/opt/QQ \
  -v neronet-native:/opt/neronet/NeroNet/native \
  ghcr.io/yukangxi/neronet-linux-container:2.2.2
```

`/opt/QQ` 与 `/opt/neronet/NeroNet/native` 必须挂卷：前者放 QQ 程序，后者是 QQ 组件目录，
后者不挂卷会出现「QQ 反复重启」（原因见 [CHANGELOG-2.2.2.md](CHANGELOG-2.2.2.md)）。

1. 打开 `http://<宿主机IP>:8080/`，输入访问密码，用手机 QQ 扫码或账号密码登录；
2. 登录完成后打开 `http://<宿主机IP>:5099/`，进入 **NeroNet 自带控制台**配置 OneBot、token 与外部客户端接入（上游原有功能）；
3. 首次启动需 30–60 秒准备虚拟显示与 QQ 客户端，可用 `docker logs -f neronet` 观察进度。

## 端口说明（反向代理 / 隧道必看）

| 容器端口 | 用途 | 是否必须映射 | 说明 |
| --- | --- | --- | --- |
| **8080** | **网页登录（扫码 / 账密 / 新设备验证）** | 要用网页登录就要映射 | 只负责把 QQ 登进容器，不是完整的协议端入口 |
| **5099** | **NeroNet 自带控制台** | **要用 OneBot / 对接 AstrBot 就要映射** | OneBot 服务端、accessToken、消息接入都在这里配置（上游原有功能） |
| 3000 | OneBot 11 HTTP | 一般不映射 | 容器内监听，供 8080 页面与控制台使用；要给外部客户端直连时再发布 |
| 3001 | OneBot 11 WebSocket | 一般不映射 | 同上 |
| 5900 | VNC（x11vnc） | 可选 | 备用手段，VNC 密码在 `/data/vnc-password.txt` |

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

控制台（5099）建议单独用一个域名或端口反代，路径前缀方式上游未提供支持，不要硬塞到同一路径下。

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
`qq-web.log`、`xvfb.log`、`x11vnc.log`。原文件仍在数据卷内，需要时可直接查看。

**首次启动**会在日志里打印网页访问密码，第一次登录直接取用：

```bash
docker logs neronet | grep 访问密码
```

密码同时保存在 `/data/webui-initial-password.txt`（600），页面「设置」里可查看与修改，
改过密码后该文件自动删除。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QQ_WEB_PASSWORD` | 空 | 首次启动时用来生成访问密码；不设则随机生成，并打印在首次容器日志里、同时写入 `/data/webui-initial-password.txt` |
| `QQ_WEB_PORT` | `8080` | 网页服务端口 |
| `QQ_TOKEN` | 空 | 覆盖 OneBot accessToken；默认自动读取 `/data/bot/config/onebot_<QQ号>.json` |
| `QQ_OB_URL` | `http://127.0.0.1:3000` | 正向连接时网页调用的 OneBot HTTP 地址（页面里可改） |
| `QQ_OB_REVERSE_HOST` | `127.0.0.1` | 反向连接时的监听地址（页面里可改） |
| `QQ_OB_REVERSE_PORT` | `3002` | 反向连接时的监听端口（页面里可改） |
| `QQ_OB_CONFIG` | `/data/qq-web-onebot.json` | 连接方式配置文件 |
| `NERONET_VNC` | `1` | 设为 `0` 不启动 VNC |
| `NERONET_QQ_EXTRA_ARGS` | 空 | 追加给 QQ 进程的启动参数（空格分隔），默认不追加；排查渲染问题时使用 |

## 网页的 QQ 连接方式（正向 / 反向）

网页要读会话、发消息，就得连到 QQ 侧的 OneBot。这一步在页面「设置 → QQ 消息连接方式」里可选两种：

| 方式 | 谁发起连接 | 适用场景 |
| --- | --- | --- |
| **正向连接**（默认） | 网页服务主动请求 QQ 的 OneBot HTTP（默认 `127.0.0.1:3000`） | QQ 与网页在同一容器，开箱即用 |
| **反向连接** | 网页服务开一个 WebSocket 端口，等 QQ 侧 OneBot 以「反向 WS」连进来，动作走这条连接 | QQ 与网页不在同一网络，或不想在网页侧填 QQ 的地址 |

反向连接的用法：

1. 页面「设置」里选「反向连接」，填监听地址（默认 `127.0.0.1:3002`）和访问令牌，保存后立即开始监听；
2. 到 NeroNet 控制台（5099）的「OneBot 配置 → 反向 WebSocket」新增一个节点，\
   地址填页面提示的 `ws://<监听地址>:<端口>/`，令牌与页面里填的一致；
3. 连上后页面会显示「QQ 已连上」，会话与发送都走这条连接。

反向连接用的是 OneBot 11 标准的反向 WebSocket 协议（`{action, params, echo}` ↔ 响应带同一个 `echo`），\
不缓存事件、不改变 QQ 侧行为。切换方式会让旧的监听或连接立即重建，配置写在 `/data/qq-web-onebot.json`（600）。

访问密码保存在 `/data/qq-web-auth.json`（权限 600）。初始密码写在 `/data/webui-initial-password.txt`，
登录后在聊天界面右上角「设置」里可查看初始密码、改密码，改密成功后该文件自动删除。
忘记密码时删掉 `qq-web-auth.json` 重启容器，会按 `QQ_WEB_PASSWORD` 重新生成并重新写出初始密码文件。

## 从源码构建

基础镜像含 QQ 客户端，**许可不允许再分发**，所以本仓库不提供基础镜像，只提供叠加层。
amd64 与 arm64 是两个独立镜像，各自用**对应架构**的基础镜像叠加：

```bash
# 1. 取上游对应版本的 Docker 构建文件（https://github.com/RinkaSK/NeroNet/releases）
#    amd64：NeroNet-<版本>-docker.zip；arm64：NeroNet-<版本>-linux-arm64-with-node
#    把对应架构的 qq.deb 放进构建目录后，按其中的说明构建出基础镜像；标签自定
docker build -t neronet:base ./NeroNet-<版本>-docker

# 2. 用本仓库的叠加层构建（amd64）
git clone https://github.com/yukangxi/neronet-linux-container.git
cd neronet-linux-container
docker build --build-arg BASE_IMAGE=neronet:base -t neronet:local .
```

或直接用脚本：

```bash
BASE_IMAGE=neronet:base ./scripts/build.sh
```

arm64 镜像同一份 `Dockerfile` 构建，只是基础镜像换成 arm64：

```bash
# 在真实 arm64 机器上；x86 宿主可用 buildx + qemu 模拟（镜像可构建，但 QQ 无法运行）
docker buildx build --platform linux/arm64 \
  --build-arg BASE_IMAGE=neronet:arm64-base \
  -t neronet:local-arm64 --load .
```

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `Dockerfile` | 叠加层构建文件 |
| `overlay/` | 注入容器的登录增强与钩子（本项目自有代码） |
| `webui/` | 内置网页登录服务与页面（本项目自有代码） |
| `scripts/` | 构建与容器启动脚本 |
| `CHANGELOG-<版本>.md` | 单个版本的更新说明（新增 / 修改 / 修复） |
| `docker-compose.yml` | 编排示例 |
| `LICENSE`、`LICENSE.zh-CN.md` | 上游许可证原文与中文参考译文 |

## 工作原理（简述）

1. 容器启动时，钩子随 QQ 主进程加载，启动本地登录代理（unix socket，仅容器内可达）；
2. 网页服务把登录请求转给登录代理，代理按 QQ 官方客户端同样的方式向腾讯请求登录/验证；
3. 验证二维码与登录结果通过接口回传网页，页面轮询到成功后登录即完成；
4. 登录之后，QQ 与 OneBot 的运行、协议端配置仍走 NeroNet 上游逻辑（控制台 5099）；网页里的会话视图只是读取容器内 OneBot HTTP 做展示，不改协议行为。

登录代理不落盘账号密码：页面把密码在浏览器里算成 32 位校验值上传，代理只在内存中使用。

## 许可与合规

- 本项目是 [NeroNet](https://github.com/RinkaSK/NeroNet) 的**下游修改版本**，按上游的 **PolyForm Noncommercial License 1.0.0** 发布，**仅限非商业用途**。
- 许可证全文见 [`LICENSE`](LICENSE)，中文参考译文见 [`LICENSE.zh-CN.md`](LICENSE.zh-CN.md)；两者不一致时以英文原文为准。
- 按许可要求保留上游声明：**Required Notice: Copyright 2026 NeroNet 项目组**。
- 再分发本镜像或修改版时，必须随附许可证全文或其链接，并保留上面这行声明。
- 本仓库**不包含** QQ 客户端、NeroNet 本体二进制或任何第三方闭源组件；镜像中的这些内容来自用户自行构建的上游基础镜像。
- 本仓库**不包含**任何账号、密码、令牌、Cookie 或聊天数据；容器运行产生的登录态只存在于使用者自己的 `/data` 卷中。
- 本项目与腾讯公司、NeroNet 上游作者均无隶属或背书关系。使用本镜像登录 QQ 需自行承担账号风险，并遵守腾讯的服务条款与当地法律法规。
- 第三方组件（AstrBot、qq-bridge 等）按各自许可提供，与本项目无关。

## 已知限制

- 已提供 `linux/amd64` 与 `linux/arm64` 两个镜像；**arm64 镜像需在真实 arm64 机器上运行**，
  在 x86 宿主用 qemu 模拟时镜像可构建、网页可访问，但 QQ 无法启动（缺 `ptrace`、GPU 进程失败、
  组件按进程内存映射校验构建标识必然不匹配），登录请在 arm64 设备上验证。
- 只覆盖登录环节：协议端配置、OneBot 接入、与 AstrBot 等客户端对接仍在上游控制台（5099）完成，本镜像未做任何简化或替代。
- 容器内 OneBot 默认监听容器内网卡，未登录前网页会提示「暂时连不上 QQ」，登录成功后自动恢复。
- 上游版本更新后需要重新基于新版基础镜像构建，本镜像不会自动跟随。
