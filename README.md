# NeroNet Linux 容器镜像（含扫码 Web UI）

> **这是原项目的下游产物，不是官方版本。** 我做的只有一件事：把
> [NeroNet](https://github.com/RinkaSK/NeroNet) **v2.1.2** 连同 Linux QQ、虚拟显示一起
> 构建成可直接 `docker run` 的镜像；NeroNet 本体一行没改，**功能与原项目 v2.1.2 完全一致**。
>
> 在此基础上把**原本要走 VNC 才能看到的登录二维码，优化成了一个 Web UI**：
> 手机扫码登录不用再开 VNC 客户端，浏览器打开就能扫。

- 原项目：<https://github.com/RinkaSK/NeroNet>
- 对应版本：**v2.1.2**（<https://github.com/RinkaSK/NeroNet/releases/tag/v2.1.2>）
- 镜像：`ghcr.io/yukangxi/neronet-linux-container:2.1.2`（`latest` 同）
- 平台：`linux/amd64`
- 许可：继承原项目 **PolyForm Noncommercial License 1.0.0**，仅限非商业用途

## 快速开始

```bash
docker pull ghcr.io/yukangxi/neronet-linux-container:2.1.2

docker run -d --name neronet \
  --restart always \
  --shm-size 1g \
  -p 8080:8080 \
  -v neronet-data:/data \
  -v neronet-qq:/opt/QQ \
  ghcr.io/yukangxi/neronet-linux-container:2.1.2
```

浏览器打开 `http://<宿主机IP>:8080/`，页面上的二维码用手机 QQ 扫一下即登录。
首次启动约 30–60 秒（要等虚拟显示和 QQ 起来），`docker logs -f neronet` 可看进度。

也可以直接用 compose（本仓库 `docker-compose.yml`）：

```bash
docker compose up -d
```

## 端口映射

| 容器端口 | 用途 | 建议映射 | 说明 |
| --- | --- | --- | --- |
| **8080** | **Web 扫码页 / 聊天页 / OneBot 转发** | **必须** `-p 8080:8080` | 常规登录就用这个，浏览器打开即可 |
| 5099 | NeroNet 自带管理界面 | 可选 `-p 127.0.0.1:6099:5099` | 原有管理端，一般不用动 |
| 5900 | x11vnc | 可选 `-p 127.0.0.1:5900:5900` | **备用手段**：正常登录用 Web 更方便，只有 Web 出问题、或需要看完整 QQ 窗口时才用它；密码在 `/data/vnc-password.txt` |
| 3000 | OneBot 11 HTTP | **不建议映射** | 容器内部使用，由 8080 转发；确需外部直连再映射到 127.0.0.1 |

compose 里对应写法：

```yaml
ports:
  - "8080:8080"          # Web 扫码页（必须）
  - "127.0.0.1:6099:5099" # 管理界面（可选）
  # - "127.0.0.1:5900:5900" # VNC（备用，按需打开）
```

> 想彻底不用 VNC：加 `-e NERONET_VNC=0`，容器就不起 5900。

## 这个 Web UI 是怎么来的

原来登录 QQ 只有一条路：开 VNC 客户端连进容器，在 QQ 登录窗里用手机扫码。麻烦且依赖客户端。
现在把这一步搬到浏览器里：

1. 容器内 `ffmpeg` 从虚拟显示 `:99`（1280×800）上抓二维码区域（`232x232 @ +524,+300`）；
2. `qr.mjs`（零依赖）解 PNG、拟合网格、按 QR 规范重画定位/时序/校正图案，必要时做
   Reed-Solomon 纠错；校验不过就返回 `bad`，**不会把错码发给前端**；
3. 服务端下发 **0/1 模块矩阵**（不是图片），前端用 DOM 方块按整数像素渲染，码区纯白方角；
4. 二维码过期时，服务端通过 VNC 的 XTEST 点一下 QQ 里的“刷新”，再抓一次。

于是扫码登录变成一个网页，不需要装任何客户端。

## 接口

| 路径 | 说明 |
| --- | --- |
| `GET /` | 扫码 / 聊天页 |
| `GET /healthz` | 状态：`{ok, qr, shotAt, upstream}` |
| `GET /qr.json` | 二维码矩阵（`?fresh=1` 才重新抓屏） |
| `GET /shot.png` | 兼容旧路径，返回 `text/plain` 矩阵 |
| `POST /api/<action>` | 转发到 OneBot 11，如 `get_login_info`、`send_private_msg` |

```bash
curl -s http://127.0.0.1:8080/api/get_login_info \
  -H 'Authorization: Bearer <accessToken>' \
  -H 'Content-Type: application/json' -d '{}'
```

`/qr.json` 返回：`state`（`ok`/`expired`/`blank`/`bad`）、`size`、`rows`（0/1 字符串数组）、
`fixed`（纠错修回的模块数）。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `QQ_TOKEN` | 镜像内置默认值 | OneBot `accessToken`。**换成你自己的**：`-e QQ_TOKEN=xxx`，要和 `/data/bot/config/onebot_<QQ号>.json` 一致 |
| `QQWEB_PORT` | `8080` | Web 监听端口 |
| `QQWEB_BIND` | `0.0.0.0` | 监听地址 |
| `QQ_ONEBOT` | `http://127.0.0.1:3000` | 容器内 OneBot 地址 |
| `QQ_QR_TTL` | `100` | 二维码缓存秒数 |
| `QQ_SHOT_SIZE` / `QQ_SHOT_AT` | `232x232` / `+524,+300` | 截图区域 |
| `QQ_CLICK_X` / `QQ_CLICK_Y` | `640` / `452` | “刷新”按钮坐标 |
| `NERONET_VNC` | `1` | `0` = 不起 VNC |
| `NERONET_VNC_PASSWORD` | 随机 | 固定 VNC 密码 |

## 数据与卷

| 路径 | 内容 |
| --- | --- |
| `/data` | QQ 登录态、OneBot 配置 `bot/config/onebot_<QQ号>.json`、日志、`vnc-password.txt` |
| `/opt/QQ` | QQ 程序目录，**必须用卷**（overlayfs 上会报 `NERONET_MODULE_MAPPING_MISMATCH`） |

换机器只需要搬 `/data` 卷，登录态和配置都在里面。

## 已知限制

- 一个容器一个 QQ 号，多号就多开（不同 `--name`/端口/`/data` 卷）。
- 只支持 `linux/amd64`，ARM 机器跑不了。
- 二维码坐标是按“1280×800 虚拟屏 + 登录窗居中”写死的；QQ 改版换布局时要调
  `QQ_SHOT_SIZE` / `QQ_SHOT_AT`。
- 首次登录必须手机扫码，验证码/设备锁无法绕过。
- `--shm-size` 太小会白屏，建议 `1g`（最低 256m）。
- 反色码（黑底白码）扫码器不认，所以码区固定白底黑码。

## 安全

- **别把 8080 直接怼公网**。放 nginx 后面并加认证：

  ```nginx
  location /qq/ {
      auth_basic "QQ Web";
      auth_basic_user_file /www/server/pass/qq.pass;
      proxy_pass http://127.0.0.1:8080/;
      proxy_buffering off;
      add_header Cache-Control "no-store" always;
  }
  ```

- 容器内 `/data/qqweb-creds.log`（600）会记录 Web 口令、OneBot token、VNC 密码，别外传。
- 镜像里的默认 token 只用于开箱验证，**部署后务必用 `-e QQ_TOKEN=` 覆盖**。

## 镜像里有什么

| 路径 | 作用 |
| --- | --- |
| `/usr/local/bin/qqweb-entrypoint` | 入口：先起 Web，再 exec 原项目 entrypoint |
| `/usr/local/bin/neronet-entrypoint` | 原项目入口 + 加固后的 QQ 启动参数 |
| `/opt/qqweb/server.mjs` | Web / 反代 / 二维码调度 |
| `/opt/qqweb/qr.mjs` | PNG 解码、网格拟合、矩阵规范化、RS 纠错 |
| `/opt/qqweb/public/index.html` | 单文件前端 |

加固后的 QQ 参数（解决 `64MB /dev/shm` 下二维码白屏）：

```
--no-sandbox --disable-dev-shm-usage --disable-background-timer-throttling
--disable-renderer-backgrounding --disable-backgrounding-occluded-windows
--disable-features=CalculateNativeWinOcclusion
```

## 许可与声明

- 原项目 NeroNet：PolyForm Noncommercial License 1.0.0，Copyright 2026 NeroNet 项目组。
  本镜像同样**不可用于商业用途**。
- Linux QQ 版权归腾讯所有，镜像内仅作客户端使用。
- OneBot v11：<https://github.com/OneBot/OneBot>。
- 可接入的机器人框架：[AstrBot](https://github.com/AstrBotDevs/AstrBot)、
  [qq-bridge](https://github.com/Derpyu520/qq-bridge)。
- 本项目与原项目作者无隶属关系，属**第三方下游构建**；镜像与文档由 AI 辅助生成、人工核对。
