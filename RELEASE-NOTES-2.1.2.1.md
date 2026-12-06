# NeroNet 2.1.2.1（Linux 容器 · 网页登录版）

本版本是在 **NeroNet 2.1.2** 之上做的二次更新，版本号沿用上游并追加 `.1`，用于标明这是下游修改版本，并非官方发布。

- 上游项目：<https://github.com/RinkaSK/NeroNet>
- 上游版本：2.1.2（<https://github.com/RinkaSK/NeroNet/releases/tag/v2.1.2>）
- 本镜像：`ghcr.io/yukangxi/neronet-linux-container:2.1.2.1`（及 `:latest`）
- 平台：`linux/amd64`

## 本次更新内容

本版本只补**登录环节**：把 QQ 登录搬进浏览器。协议端（OneBot 服务端、accessToken、消息接入、
AstrBot 等外部客户端对接）仍由 NeroNet 自带控制台负责，本镜像未改动、也不替代它。

1. **网页完成 QQ 登录**：手机 QQ 扫码、账号密码、本机记录一键登录三条路径都在浏览器里完成，不再需要 VNC 客户端。
2. **新设备验证**：账密登录触发新设备验证时，页面弹出验证二维码，手机确认后完成登录。
3. **中文提示与自动重试**：读取账号信息自动重试；错误提示全部中文，不再出现英文错误码。
4. **自带访问密码**：页面登录用 scrypt 哈希 + HMAC 签名 Cookie，首次启动自动生成初始密码，写在 `/data/webui-initial-password.txt`（600）。
   进入聊天界面后，右上角「设置」里可查看初始密码、修改访问密码；改密成功后初始密码文件自动删除。
   首次生成的密码只在容器日志里打印一次，之后不再记录。
5. **控制台初始密码**：上游 5099 控制台首次登录时，容器为它生成初始密码并保存到
   `/data/neronet-console-initial-password.txt`（600），「设置」里可查看；控制台密码改过或非首次登录时不显示。
6. **镜像自包含**：网页服务随容器启动，容器内直连 OneBot，宿主不需要额外进程、不需要 Docker Socket 权限。

登录后页面可以看看会话、发消息，属于辅助视图；协议端配置仍请到 5099 控制台完成。

## 端口（反向代理 / 隧道）

| 端口 | 用途 | 说明 |
| --- | --- | --- |
| **8080** | **网页登录（扫码 / 账密 / 新设备验证）** | 只负责登录，不是协议端入口 |
| **5099** | **NeroNet 自带控制台** | OneBot 服务端、token、消息接入都在这里配置，需要对接客户端时要映射 |
| 3000 / 3001 | OneBot 11 HTTP / WebSocket | 一般只在容器内使用 |
| 5900 | VNC（备用） | 可选，密码在 `/data/vnc-password.txt` |

反代或隧道按用途分开指向：登录指 8080，控制台指 5099。只把 8080 暴露出去，不等于整套功能可用。

## 使用

```bash
docker run -d --name neronet --restart always --shm-size 1g \
  -p 8080:8080 -p 5099:5099 -e QQ_WEB_PASSWORD='自己设的访问密码' \
  -v neronet-data:/data -v neronet-qq:/opt/QQ \
  ghcr.io/yukangxi/neronet-linux-container:2.1.2.1
```

打开 `http://<IP>:8080/`，输入访问密码后扫码或账密登录；登录完成后到 `http://<IP>:5099/` 的
NeroNet 控制台配置 OneBot 与外部客户端接入。

## 许可与合规声明

- 本镜像及其仓库是 [NeroNet](https://github.com/RinkaSK/NeroNet) 的**下游衍生版本**，按上游 **PolyForm Noncommercial License 1.0.0** 发布，**仅限非商业用途**。
- 保留上游声明：**Required Notice: Copyright 2026 NeroNet 项目组**。
- 许可全文随仓库提供（`LICENSE`，中文参考译文 `LICENSE.zh-CN.md`）；再分发时须一并保留许可与上述声明。
- **不再分发 QQ 客户端或 NeroNet 本体**：本仓库只包含叠加层源码、Dockerfile 与文档；基础镜像需使用者按上游说明自行构建。
- 仓库内含的 `overlay/`、`webui/` 为本项目自有代码，作为 NeroNet 衍生作品适用同一许可。
- 不含任何账号、密码、令牌、Cookie 或聊天数据。
- 与腾讯公司、NeroNet 上游作者无隶属或背书关系；登录 QQ 的账号风险与合规责任由使用者自行承担。
- 第三方组件（AstrBot、qq-bridge 等）按各自许可提供。

## 校验

- 构建后自检：容器内网页返回 200、登录页可提交、`/qq/state` 与 `/api/*` 转发正常。
- 基础镜像：`neronet:2.1.2`（由上游 `NeroNet-2.1.2-docker.zip` 构建，含 QQ 3.2.36）。
