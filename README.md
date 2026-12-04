# NeroNet Linux 容器镜像（含扫码 Web UI）

## 这是什么

这是 [NeroNet](https://github.com/RinkaSK/NeroNet) 的**下游构建产物**，并非官方版本。

构建内容只有一项：把 NeroNet **v2.1.2** 与 Linux QQ、虚拟显示一起打包成可直接运行的
Docker 镜像。NeroNet 本体未经任何修改，**功能与原项目 v2.1.2 保持一致**。

在此基础上，原本必须通过 VNC 客户端才能看到的登录二维码，被改造为浏览器内的 Web UI：
无需安装任何客户端，打开网页即可用手机扫码登录。

| 项 | 内容 |
| --- | --- |
| 原项目 | <https://github.com/RinkaSK/NeroNet> |
| 上游版本 | v2.1.2（[Release](https://github.com/RinkaSK/NeroNet/releases/tag/v2.1.2)） |
| 镜像地址 | `ghcr.io/yukangxi/neronet-linux-container:2.1.2`（`:latest` 指向同一版本） |
| 支持平台 | `linux/amd64` |
| 许可证 | 沿用上游 PolyForm Noncommercial License 1.0.0，仅限非商业用途 |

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

容器启动后，在浏览器中访问 `http://<宿主机IP>:8080/`，使用手机 QQ 扫描页面上的二维码完成登录。
首次启动需要 30–60 秒（虚拟显示与 QQ 客户端初始化），可通过 `docker logs -f neronet` 观察进度。

也可以使用本仓库提供的 compose 文件：

```bash
docker compose up -d
```

## 端口映射

| 容器端口 | 用途 | 映射建议 | 说明 |
| --- | --- | --- | --- |
| **8080** | Web 页面（扫码登录、聊天、OneBot 转发） | **必须** `-p 8080:8080` | 日常登录使用此端口，浏览器直接访问 |
| 5099 | NeroNet 自带管理界面 | 可选 `-p 127.0.0.1:6099:5099` | 沿用上游的管理端，一般无需改动 |
| 5900 | x11vnc | 可选 `-p 127.0.0.1:5900:5900` | **备用手段**：正常登录使用 Web 更方便；仅在 Web 异常或需要查看完整 QQ 窗口时使用。密码位于 `/data/vnc-password.txt` |
| 3000 | OneBot 11 HTTP | 不建议映射 | 仅供容器内部使用，由 8080 转发；确需外部直连时映射到 `127.0.0.1` |

对应的 compose 写法：

```yaml
ports:
  - "8080:8080"            # Web 页面（必须）
  - "127.0.0.1:6099:5099"  # 管理界面（可选）
  # - "127.0.0.1:5900:5900"  # VNC（备用，按需启用）
```

如不需要 VNC，可设置 `-e NERONET_VNC=0`，容器将不再启动 5900 服务。

## Web UI 的工作方式

上游的登录流程需要连接 VNC 查看 QQ 登录窗口并扫码；本镜像将这一步骤迁移至浏览器：

1. 容器内的 `ffmpeg` 从虚拟显示 `:99`（1280×800）截取二维码区域（`232x232 @ +524,+300`）；
2. `qr.mjs` 解码 PNG，拟合网格，按 QR 规范重绘定位图案、时序图案与校正图案，
   必要时执行 Reed-Solomon 纠错；校验失败时返回 `bad`，不会向下游输出错误矩阵；
3. 服务端下发 **0/1 模块矩阵**而非图片，前端以 DOM 方块按整数像素渲染，码区固定为纯白方角；
4. 二维码过期时，服务端通过 VNC 的 XTEST 点击 QQ 界面中的“刷新”，随后重新截图。

最终效果是扫码登录成为一个普通网页，无需安装客户端。

## 接口

| 路径 | 说明 |
| --- | --- |
| `GET /` | 扫码与聊天页面 |
| `GET /healthz` | 运行状态，返回 `{ok, qr, shotAt, upstream}` |
| `GET /qr.json` | 二维码矩阵；带 `?fresh=1` 时重新截图 |
| `GET /shot.png` | 兼容旧路径，返回 `text/plain` 格式的矩阵 |
| `POST /api/<action>` | 转发至 OneBot 11，例如 `get_login_info`、`send_private_msg` |

```bash
curl -s http://127.0.0.1:8080/api/get_login_info \
  -H 'Authorization: Bearer <accessToken>' \
  -H 'Content-Type: application/json' -d '{}'
```

`/qr.json` 的返回字段：`state`（`ok` / `expired` / `blank` / `bad`）、`size`（二维码边长）、
`rows`（逐行 0/1 字符串）、`fixed`（本次纠错修正的模块数）。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QQ_TOKEN` | 镜像内置默认值 | OneBot `accessToken`。**请使用自己的值覆盖**（`-e QQ_TOKEN=xxx`），并与 `/data/bot/config/onebot_<QQ号>.json` 保持一致 |
| `QQWEB_PORT` | `8080` | Web 服务监听端口 |
| `QQWEB_BIND` | `0.0.0.0` | Web 服务监听地址 |
| `QQ_ONEBOT` | `http://127.0.0.1:3000` | 容器内 OneBot 服务地址 |
| `QQ_QR_TTL` | `100` | 二维码缓存有效秒数 |
| `QQ_SHOT_SIZE` / `QQ_SHOT_AT` | `232x232` / `+524,+300` | 二维码截图区域 |
| `QQ_CLICK_X` / `QQ_CLICK_Y` | `640` / `452` | “刷新”按钮的点击坐标 |
| `NERONET_VNC` | `1` | 设为 `0` 时关闭 VNC |
| `NERONET_VNC_PASSWORD` | 随机生成 | 指定固定的 VNC 密码 |

## 数据与卷

| 路径 | 内容 |
| --- | --- |
| `/data` | QQ 登录状态、OneBot 配置 `bot/config/onebot_<QQ号>.json`、日志、`vnc-password.txt` |
| `/opt/QQ` | QQ 程序目录。**必须挂载为卷**，否则在 overlayfs 上会报 `NERONET_MODULE_MAPPING_MISMATCH` |

迁移到其他机器时，只需迁移 `/data` 卷，登录状态与配置均在其中。

## 已知限制

- 一个容器对应一个 QQ 号；多账号需启动多个实例，并分别指定容器名、端口与 `/data` 卷。
- 仅支持 `linux/amd64`，ARM 架构无法运行。
- 二维码截图区域固定为“1280×800 虚拟屏、登录窗口居中”的情形。QQ 更新界面布局后，
  需要调整 `QQ_SHOT_SIZE` 与 `QQ_SHOT_AT`。
- 首次登录必须由手机 QQ 扫码，验证码与设备锁无法绕过。
- `--shm-size` 过小会导致二维码区域白屏，建议 `1g`，最低 `256m`。
- 扫码器通常无法识别反色二维码（黑底白码），因此码区固定为白底黑码。

## 安全建议

- **不要将 8080 端口直接暴露到公网**，应置于 nginx 之后并启用认证：

  ```nginx
  location /qq/ {
      auth_basic "QQ Web";
      auth_basic_user_file /www/server/pass/qq.pass;
      proxy_pass http://127.0.0.1:8080/;
      proxy_buffering off;
      add_header Cache-Control "no-store" always;
  }
  ```

- 容器内 `/data/qqweb-creds.log`（权限 600）记录 Web 口令、OneBot token 与 VNC 密码，请勿外传。
- 镜像内置的默认 token 仅用于开箱验证，正式部署时请通过 `-e QQ_TOKEN=` 覆盖。

## 镜像内容

| 路径 | 作用 |
| --- | --- |
| `/usr/local/bin/qqweb-entrypoint` | 容器入口：先启动 Web 服务，再执行上游 entrypoint |
| `/usr/local/bin/neronet-entrypoint` | 上游入口脚本，附带加固后的 QQ 启动参数 |
| `/opt/qqweb/server.mjs` | Web 服务、OneBot 转发与二维码调度 |
| `/opt/qqweb/qr.mjs` | PNG 解码、网格拟合、矩阵规范化与 Reed-Solomon 纠错 |
| `/opt/qqweb/public/index.html` | 前端页面（单文件） |

加固后的 QQ 启动参数（用于解决默认 `64MB /dev/shm` 下二维码白屏的问题）：

```
--no-sandbox --disable-dev-shm-usage --disable-background-timer-throttling
--disable-renderer-backgrounding --disable-backgrounding-occluded-windows
--disable-features=CalculateNativeWinOcclusion
```

## 许可与声明

- **NeroNet**：PolyForm Noncommercial License 1.0.0，Copyright 2026 NeroNet 项目组。
  本镜像沿用同一许可证，**不可用于商业用途**。
- **Linux QQ**：版权归腾讯所有，仅作为客户端包含在镜像中。
- **OneBot v11**：<https://github.com/OneBot/OneBot>。
- 可接入的机器人框架：[AstrBot](https://github.com/AstrBotDevs/AstrBot)、
  [qq-bridge](https://github.com/Derpyu520/qq-bridge)。
- 本项目与上游作者无隶属关系，属第三方下游构建；镜像与文档由 AI 辅助生成、人工核对。
