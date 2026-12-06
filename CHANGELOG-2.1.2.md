# NeroNet 2.1.2 更新说明（Linux 容器 · 网页扫码版）

- 上游版本：NeroNet v2.1.2（<https://github.com/RinkaSK/NeroNet/releases/tag/v2.1.2>）
- 镜像标签：`ghcr.io/yukangxi/neronet-linux-container:2.1.2`（`:latest` 同步）
- 平台：`linux/amd64`
- 性质：本项目首个公开版本，NeroNet 本体未改动，只在镜像里加了网页扫码

## 新增功能

- **一体化镜像**：NeroNet v2.1.2 + Linux QQ + 虚拟显示（Xvfb `:99`，1280×800）+ x11vnc
  打成一个可直接 `docker run` 的镜像。
- **网页扫码登录**：容器内用 `ffmpeg` 抓虚拟屏上的二维码（抓取区 `232x232 @ +524,+300`），
  `qr.mjs` 解码后向页面下发 0/1 模块矩阵，前端用 DOM 方块按整数像素渲染，不再需要 VNC 客户端。
- **二维码纠错与刷新**：解码时做网格拟合与 Reed-Solomon 纠错，校验不过返回 `bad`、不下发错码；
  二维码过期时通过 XTEST 点击 QQ 的「刷新」按钮重新抓取。
- **聊天视图与 OneBot 转发**：页面可查看会话、发送消息，`POST /api/<action>` 转发到容器内 OneBot 11 HTTP。
- **接口**：`/healthz`、`/qr.json`（`?fresh=1` 重新抓屏）、`/shot.png`、`/api/<action>`。
- **编排示例**：仓库提供 `docker-compose.yml`。

## 修改项

- 加固 QQ 启动参数（`--no-sandbox`、`--disable-dev-shm-usage`、关闭后台节流与遮挡检测等）。
- 入口脚本先拉起网页服务，再 `exec` 上游 entrypoint；`/data/qqweb-creds.log`（600）记录网页口令、
  OneBot token 与 VNC 密码。
- 二维码固定为白底黑码：反色码多数扫码器不识别。
- 端口约定：`8080` 网页、`5099` 上游控制台、`3000` 容器内 OneBot HTTP、`5900` VNC（可用 `NERONET_VNC=0` 关闭）。

## 修复项

- **64MB `/dev/shm` 下二维码白屏**：渲染进程被后台节流、共享内存不足，改用加固后的 QQ 启动参数，
  并在文档中要求 `--shm-size 1g`（最低 256m）。

## 已知限制

- 二维码抓取坐标按「1280×800 虚拟屏 + 登录窗居中」写死，QQ 改版换布局时要调 `QQ_SHOT_SIZE` / `QQ_SHOT_AT`。
- 仅 `linux/amd64`；一个容器一个 QQ 号，多号需多开。
- 首次登录必须手机扫码，验证码与设备锁无法绕过。
- 网页默认没有自带密码，需自行用 Nginx `auth_basic` 或隧道保护，不要直接把 8080 暴露到公网。
- `/opt/QQ` 必须使用数据卷，overlayfs 上会报 `NERONET_MODULE_MAPPING_MISMATCH`。
