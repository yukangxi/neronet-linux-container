# NeroNet Linux 镜像 2.3.3

2026-12-26 发布，基于 [NeroNet v2.3.3](https://github.com/RinkaSK/NeroNet/releases/tag/v2.3.3)（2026-12-22 发布）。

## 上游与镜像

- 本地构建标签：`neronet:2.3.3-linux-amd64`、`neronet:2.3.3-linux-arm64`（导入离线包后为 `neronet:2.3.3-qq-web-linux-amd64` / `-arm64`）。
- GHCR 多架构：`ghcr.io/yukangxi/neronet-linux-container:2.3.3`、`:latest`；单架构：`:2.3.3-linux-amd64`、`:2.3.3-linux-arm64`。
- amd64 镜像大小：1,067,344,106 字节（Docker inspect 口径）。
- arm64 镜像：已构建并推送 GHCR；按发布要求未执行完整真机测试。
- 上游发行摘要：`NeroNet-2.3.3-linux-x64-with-node.tar.gz` `e1d2b7cf71d01660b5951d617a1de662ca59828ae1d891046e8d23e95871f736`；`NeroNet-2.3.3-linux-arm64-with-node.tar.gz` `00c60efaa5aad09e0e8c3d046c9576c5639017e071ab759a07dc61da61492215`；`NeroNet-2.3.3-docker.zip` `5e467c52f2c5d51de5ec056cf33e9bf164d937c3b97d1fe93b8f2d7e09f88a89`。

## 更新内容

### QQ 与登录稳定性

- QQ 自动下载网络总预算由 180 秒延长到 10 分钟，安装锁等待延长到 5 分钟。
- 网页上传 QQ 安装包的 HTTP 请求超时由 Node 默认 5 分钟提高到 20 分钟。
- 修复勾选自动登录后重启 QQ 崩溃的问题：本机存在登录记录且尚未登录时不再申请二维码，避免 `startPolling` 拖垮 QQ 主进程；新增 `/auto-login/clear`，登录页支持自动登录提示与「清除记录并扫码」。

### 自研网页（8080）

- 群头像通过 `/media/group-avatar/<群号>` 服务端代理读取 QQ 群头像，带 12 小时缓存与失败回退。
- 群主 / 管理员适配：展示身份标识，按能力开放禁言 / 解除禁言、移出成员、设置 / 取消管理员，以及管理员 / 群主撤回他人消息（受 NeroNet `group-admin` 动作权限控制）。
- 优化聊天图片、动态表情、QQ 系统表情与输入框图片预览尺寸。
- 每个位置只保留一个头像框（列表、聊天头部、详情、消息）。
- 移除毛玻璃设置、相关本地存储与全部 `backdrop-filter` 样式。
- 保留原有亮色 / 暗色，新增亮色「海盐 / 暖霞 / 紫藤」与暗色「深海 / 暮色 / 夜紫」，共 8 套主题；亮暗数量一致，顶部外观按钮按配对切换，浏览器记住选择。

### 部署与反向代理

- 路径拆分：域名根路径 `/` 反代到各容器 NeroNet 原生控制台（5099）；`/QQ/` 反代到自研登录网页（8080）；`/QQ`、`/qq`、`/qq/` 均 301 到 `/QQ/`，避免大小写路径落到原生控制台。
- 站点使用独立域名与 TLS 证书，Nginx 同时兼容 HTTP 与 HTTPS 回源。

## 离线包与 Release

GitHub Release：[v2.3.3](https://github.com/yukangxi/neronet-linux-container/releases/tag/v2.3.3)

- `neronet-2.3.3-linux-amd64.tar.gz`：290,218,029 字节，SHA-256 `2eea8794b93de956a48f4629a1538f2630d3b60f2fd528e9b7d70838a2bc330b`
- `neronet-2.3.3-linux-arm64.tar.gz`：284,527,411 字节，SHA-256 `9b2e2a2beeecc66fa477c511814f51c964dd16ccd15c314da9476a5938c72b37`
- `SHA256SUMS.txt`

## 验证

- Node 回归：`node --test tests/*.test.mjs`，**43/43 通过**。
- 浏览器回归：`node tests/ui-browser.mjs`，**33/33 通过**，页面 JavaScript 错误 0；覆盖 8 套主题与对比度、布局、群头像、群主 / 管理员、自动登录清理 / 恢复、图片表情尺寸与毛玻璃移除。
- 测试容器验证（发布前）：QQ 3.2.36-55539 安装、NeroNet 2.3.3 启动、登录代理、真实二维码生成；正式容器当前均为 healthy，重启次数 0。
- arm64 镜像按发布要求未执行完整测试；仅确认架构与运行时文件存在。

## 构建

```bash
VERSION=2.3.3 PLATFORM=linux/amd64 IMAGE=neronet:2.3.3-qq-web-linux-amd64 ./scripts/build.sh
VERSION=2.3.3 PLATFORM=linux/arm64 IMAGE=neronet:2.3.3-qq-web-linux-arm64 ./scripts/build.sh
```
