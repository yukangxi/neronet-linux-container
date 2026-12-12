# NeroNet 2.2.2 更新说明（Linux 容器 · 网页登录版）

- 上游版本：NeroNet 2.2.2（<https://github.com/RinkaSK/NeroNet/releases/tag/v2.2.2>）
- 镜像标签：`ghcr.io/yukangxi/neronet-linux-container:2.2.2`（`linux/amd64`）、
  `ghcr.io/yukangxi/neronet-linux-container:2.2.2-arm64`（`linux/arm64`）
- 构建方式：以 `neronet:2.2.2-base` / `neronet:2.2.2-base-arm64` 为基础重新叠加网页、登录钩子与启动脚本；
  QQ 客户端与 NeroNet 本体沿用基础镜像，未改动
- 平台：`linux/amd64`、`linux/arm64`（arm64 需在真实 arm64 机器上运行，见「已知限制」）

## 镜像内的文件

二次发行的自有代码全部落在下面这些路径，不存在于宿主机，也不读取宿主机文件：

| 镜像内路径 | 作用 |
| --- | --- |
| `/opt/neronet-web/index.html` | 网页登录页面（单文件，含样式与脚本） |
| `/opt/neronet-web/server.mjs` | 网页服务：访问密码、扫码、账密、验证、消息视图 |
| `/opt/neronet-login/agent.js` | 登录代理：向腾讯请求登录、验证与二维码，供网页调用 |
| `/opt/neronet-login/qrgen.js` | 二维码矩阵生成 |
| `/opt/neronet-probe/probe.js` | 启动探针：确认 QQ 与会话状态 |
| `/opt/QQ/resources/app/zz_hook.js` | QQ 主进程钩子，`package.json` 的 `main` 指向它 |
| `/usr/local/bin/neronet-web-entry` | 容器入口：先起网页服务，再交给上游入口 |

镜像内不含任何账号、密码、令牌、Cookie 或聊天数据：`/data` 在镜像里是空目录，
登录态只在使用者自己的数据卷中产生；镜像配置环境变量只有 `PATH`、`LANG`、`TZ`、`QQ_*` 一类，
构建历史里没有宿主机路径与凭据。

## 新增功能

- **页面内完成人机验证**：账密登录遇到人机验证时，页面可直接内嵌验证框完成，
  不必跳转新窗口；验证通过后自动继续登录。验证框加载不出来时仍保留「在新窗口完成」的链接。
- **验证方式与设备确认**：代理代发 `QueryVerifyReason` / `QueryVerifyList`，
  把可用验证方式（扫码、密码、短信等）列到页面上；新设备确认在同一页面弹出二维码。
- **一键登录**：本机登录过的账号列在「一键登录」页，点一下即用已保存的凭据登录。
- **设置面板**：
  - 修改访问密码（校验旧密码后写入 `/data/qq-web-auth.json`，600）；
  - 查看初始密码与控制台初始密码；
  - 修改网页端口（1024–65535，改前探测占用，失败自动退回原端口）。
- **深色 / 浅色主题**：默认跟随系统，可手动切换；二维码在切换后按新主题重绘。
- **二维码自绘**：按卡片内容区实时绘制，优先输出位图（长按可保存 PNG），
  取不出位图时退回 DOM 方块；统一保留标准 4 模块静区。
- **`linux/arm64` 镜像**：同一份 `Dockerfile` 换用 arm64 基础镜像（`ubuntu:24.04` +
  `QQ_3.2.36_261202_arm64_01.deb` + 上游 `NeroNet-2.2.2-linux-arm64-with-node`）构建，
  叠加层代码与 amd64 完全一致，标签 `:2.2.2-arm64`。
  arm64 镜像**不含 `:latest`**，`:latest` 仍指向 amd64。

## 修改项

- **登录票据**：回传票据时带上本轮登录的 `step`，二进制字段按 Buffer 原样回传。
  老逻辑把这两处当普通字符串处理，腾讯侧会判票据无效，表现为验证做完立刻提示
  「身份验证时间过长 / 流程已失效」（`140022012`、`140022015`）。
- **验证会话换新**：腾讯的验证会话很短，点开验证前先用同一份密码换一张最新票据
  （最多用 15 秒），过期后就地换新并重开验证框，不再让用户反复重来。
- **验证与取码互不打断**：验证框打开期间暂停后台轮询与自动取码，不再把二维码弹窗盖上来。
- **二维码卡片**：两个主题共用同一套卡片框（圆角、中性描边、padding 一致，无投影与高光），
  只有码面底色相反——浅色 `#ffffff` 底深点，深色 `#17191c` 底浅点，深色下不再出现纯黑方块。
- **构建参数**：`Dockerfile` 增加 `NERONET_VERSION`，标签、`org.opencontainers.image.version`
  与 `NERONET_LOCAL_BUILD` 一并跟随，不必改文件即可构建新版本。
- **QQ 启动参数可追加**：新增可选环境变量 `NERONET_QQ_EXTRA_ARGS`（空格分隔），
  非空时追加到 QQ 启动参数末尾；默认不设，行为与之前完全一致。排查渲染、
  GPU 相关问题时不必重建镜像。
- **容器日志收全量运行日志**：`docker logs` 输出本入口脚本、网页服务与上游 NeroNet / QQ
  的原始输出，统一为「ISO8601 时间 内容」，不加任何来源标签；数据卷内由进程写文件的日志
  （`.neronet-login/agent.log`、`boot.log`、`hook-error.log`、`bot/qq-output.log`、
  `bot/logs/neronet-<日期>.log`、`bot/supervisor-*.out.log|*.err.log`、`qq-console.log`、`qq-web.log`、
  `xvfb.log`、`x11vnc.log`）也转发进容器日志，一个入口就能排查全部环节。
- **首次启动在日志里给出访问密码**：第一次启动时 `docker logs` 直接打印网页访问密码，
  不必再翻数据目录；密码同时保存在 `/data/webui-initial-password.txt`（600），
  页面「设置」可查看、修改，改过密码后该文件自动删除。

## 修复项

- **QQ 反复重启**：2.2.2 用 `/proc/<pid>/maps` 的 inode + 设备号判断组件是否已加载，
  overlayfs 下镜像层文件的设备号与 maps 记录不一致会被误判，导致 QQ 被反复重启。
  新增 `/opt/neronet/NeroNet/native` 独立卷，卷内文件与 maps 记录同处一层文件系统，比对可命中。
- **二维码「码小框大」**：内核给的矩阵自带静区，再补一圈就会留白过大；
  现在先裁掉四周空白，再按标准 4 模块静区绘制，码面铺满卡片内容区。
- **主题切换后二维码配色不跟随**：改为从 CSS 变量取色，切换主题即重绘。
- **登录页出现两个「显示密码」小眼睛**：浏览器（Edge/Chrome）与密码管理器会在
  原生密码框上再叠一个自己的显示按钮。现在用 `::-ms-reveal`、
  `::-webkit-credentials-auto-fill-button` 等规则隐藏原生控件，只保留页面自带的一个小眼睛。

## 兼容与升级

- 数据卷沿用：`/data`（登录态、OneBot 配置、网页密码、日志）可直接沿用旧卷。
- **新增卷**：`/opt/neronet/NeroNet/native` 必须挂卷，否则会出现上面那条「QQ 反复重启」；
  升级时给容器补一个命名卷即可，卷内文件会从镜像初始化。
- 从 2.2.0 升级：`docker rm -f` 旧容器后用同一条 `docker run` 重建，
  把镜像标签换成 `:2.2.2`、补上 native 卷，`/data` 与 `/opt/QQ` 卷保持不变。
- 已同时发布 `linux/amd64` 与 `linux/arm64` 两个镜像，标签分别为 `:2.2.2` 与 `:2.2.2-arm64`；
  两者叠加层代码相同，只换基础镜像，数据卷与运行参数一致。

## 已知限制

- 人机验证依赖腾讯的验证页脚本；其接口或参数变化时可能需要更新代理。
- 修改网页端口不会改动 Docker 的端口映射，需要同步调整 `-p 宿主端口:容器端口`。
- 验证码、滑块等仍由用户本人完成，本镜像不做任何识别或代答。
- **arm64 镜像需在真实 arm64 机器上运行**：在 x86 宿主用 qemu 模拟时，镜像可正常构建、
  网页可访问，但 QQ 起不来——`ptrace` 未实现（crashpad 失效）、GPU 进程拉起失败
  （`error_code=1002`），即使绕过这两项，组件按进程内存映射校验 QQ 构建标识也会
  因 qemu 映射而必然不匹配（`NERONET_MODULE_BUILD_ID_MISMATCH`）而停掉 QQ。
  这是模拟层限制，非镜像缺陷，登录请到 arm64 设备上验证。
