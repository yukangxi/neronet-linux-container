# NeroNet Linux 容器镜像（带网页扫码 / 账密登录）

[NeroNet](https://github.com/RinkaSK/NeroNet) 的**下游二次发行镜像**，上游版本 **2.1.2**，本镜像版本 **2.1.2.1**。

在上游镜像基础上只做两件事：

1. **网页端完成 QQ 登录**：不用装 VNC 客户端，浏览器里扫码或填账号密码就能把 QQ 登进容器；
2. **网页端直接聊天**：登录后可以在同一页面查看群/好友列表、看历史消息、发消息。

NeroNet 本体、QQ 客户端、OneBot 实现均未改动，功能与上游 2.1.2 一致。

| 项 | 内容 |
| --- | --- |
| 上游项目 | <https://github.com/RinkaSK/NeroNet> |
| 上游版本 | 2.1.2（[Release](https://github.com/RinkaSK/NeroNet/releases/tag/v2.1.2)） |
| 本镜像版本 | **2.1.2.1**（2.1.2 的二次更新，非官方版本） |
| 镜像地址 | `ghcr.io/yukangxi/neronet-linux-container:2.1.2.1`（`:latest` 指向同一版本） |
| 支持平台 | `linux/amd64` |
| 许可证 | PolyForm Noncommercial License 1.0.0，**仅限非商业用途**，详见下文「许可与合规」 |

## 本次更新内容（2.1.2 → 2.1.2.1）

- **新增网页登录**：手机 QQ 扫码登录、账号密码登录、本机记录一键登录，三条路都在页面上完成，不再依赖 VNC。
- **新增网页聊天**：群聊/好友列表、历史消息、发送消息、搜索，手机和桌面都能用。
- **新设备验证**：账密登录遇到新设备验证时，页面直接弹出验证二维码，手机确认后自动进入聊天界面。
- **失败重试与提示**：读取账号信息失败会自动重试；错误提示全部改为中文说明，不再出现英文错误码。
- **访问密码保护**：页面自带密码登录（scrypt 哈希 + HMAC 签名 Cookie），首次启动自动生成，密码文件在 `/data/qq-web-auth.json`。
- **镜像自包含**：网页服务随容器一起启动，容器内直接访问 OneBot，不需要宿主机再跑任何辅助进程或 Docker Socket 权限。

## 快速开始

```bash
docker run -d --name neronet \
  --restart always \
  --shm-size 1g \
  -p 8080:8080 \
  -e QQ_WEB_PASSWORD='自己设一个访问密码' \
  -v neronet-data:/data \
  -v neronet-qq:/opt/QQ \
  ghcr.io/yukangxi/neronet-linux-container:2.1.2.1
```

打开 `http://<宿主机IP>:8080/`，输入访问密码，然后用手机 QQ 扫码（或账号密码）登录。
首次启动需 30–60 秒准备虚拟显示与 QQ 客户端，可用 `docker logs -f neronet` 观察进度。

## 端口说明（反向代理 / 隧道必看）

| 容器端口 | 用途 | 是否必须映射 | 说明 |
| --- | --- | --- | --- |
| **8080** | **网页端：登录 + 聊天 + OneBot 转发** | **必须** | 日常使用只映射这一个端口即可；反向代理直接指到它 |
| 5099 | NeroNet 自带管理界面 | 可选 | 上游原有管理端，账号密码与 OneBot 配置在这里 |
| 3000 | OneBot 11 HTTP | 一般不映射 | 容器内监听，由 8080 页面转发；需要给外部 OneBot 客户端用时再发布 |
| 3001 | OneBot 11 WebSocket | 一般不映射 | 同上 |
| 5900 | VNC（x11vnc） | 可选 | 备用手段，VNC 密码在 `/data/vnc-password.txt` |

**Web 服务端口就是 8080**，做 Nginx / Caddy 反代或 Cloudflare Tunnel、frp 等隧道时，直接指向容器的 8080 即可，不需要额外路径前缀。

反向代理示例（Nginx，注意放行 WebSocket 与上传体积）：

```nginx
server {
    listen 443 ssl http2;
    server_name qq.example.com;

    # 证书略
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

> 网页有访问密码，但**不要在没有 HTTPS 的情况下直接暴露到公网**；用隧道或反代时请一并配置 HTTPS。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QQ_WEB_PASSWORD` | 空 | 首次启动时用来生成访问密码；不设则随机生成并打印在 `docker logs` 里 |
| `QQ_WEB_PORT` | `8080` | 网页服务端口 |
| `QQ_TOKEN` | 空 | 覆盖 OneBot accessToken；默认自动读取 `/data/bot/config/onebot_<QQ号>.json` |
| `NERONET_VNC` | `1` | 设为 `0` 不启动 VNC |

访问密码文件为 `/data/qq-web-auth.json`（权限 600）。忘记密码时删掉该文件重启容器，会按 `QQ_WEB_PASSWORD` 重新生成。

## 从源码构建

基础镜像含 QQ 客户端，**许可不允许再分发**，所以本仓库不提供基础镜像，只提供叠加层。构建步骤：

```bash
# 1. 取上游 2.1.2 的 Docker 构建文件（https://github.com/RinkaSK/NeroNet/releases/tag/v2.1.2）
#    解压 NeroNet-2.1.2-docker.zip 后按其中的说明构建出基础镜像
docker build -t neronet:2.1.2 ./NeroNet-2.1.2-docker

# 2. 用本仓库的叠加层构建
git clone https://github.com/yukangxi/neronet-linux-container.git
cd neronet-linux-container
docker build --build-arg BASE_IMAGE=neronet:2.1.2 -t neronet:2.1.2.1 .
```

或直接用脚本：

```bash
BASE_IMAGE=neronet:2.1.2 ./scripts/build.sh
```

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `Dockerfile` | 叠加层构建文件 |
| `overlay/` | 注入容器的登录增强与钩子（本项目自有代码） |
| `webui/` | 内置网页服务与前端页面（本项目自有代码） |
| `scripts/` | 构建与容器启动脚本 |
| `docker-compose.yml` | 编排示例 |
| `LICENSE`、`LICENSE.zh-CN.md` | 上游许可证原文与中文参考译文 |

## 工作原理（简述）

1. 容器启动时，钩子随 QQ 主进程加载，启动本地登录代理（unix socket，仅容器内可达）；
2. 网页服务把登录请求转给登录代理，代理按 QQ 官方客户端同样的方式向腾讯请求登录/验证；
3. 验证二维码与登录结果通过接口回传网页，页面轮询到成功即进入聊天界面；
4. 聊天消息走容器内 OneBot 11 的 HTTP 接口，网页只做转发与展示。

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

- 仅构建了 `linux/amd64`；ARM64 需自行用上游 ARM64 基础镜像构建。
- 容器内 OneBot 默认监听容器内网卡，未登录前 8080 页面会提示「暂时连不上 QQ」，登录成功后自动恢复。
- 上游 2.1.2 之后的行为变化不会自动跟随，升级需重新基于新版基础镜像构建。
