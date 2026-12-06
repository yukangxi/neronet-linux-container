# NeroNet 2.2.0 更新说明（Linux 容器 · 网页登录版）

- 上游版本：NeroNet 2.2.0（<https://github.com/RinkaSK/NeroNet/releases/tag/v2.2.0>）
- 镜像标签：`ghcr.io/yukangxi/neronet-linux-container:2.2.0`、`:latest`
- 清单 digest：`sha256:08ff9f9a28de2af0408d72d65c39f352c033985036606e9453b968d444bc56a8`（`linux/amd64`，Docker schema2 单架构清单，老版本 Docker 与 NAS 可直接拉取；`:2.2.0` 与 `:latest` 同指该清单）
- 对应代码提交：`2d9f5bf`
- 构建方式：在已有 2.2.0 镜像上增量叠加，只替换网页与入口脚本，基础层与 QQ 客户端未重建

## 新增功能

- **QQ 消息连接方式可配置**：网页「设置」里可选
  - 正向连接（默认）：网页主动请求 QQ 侧 OneBot HTTP，默认 `http://127.0.0.1:3000`；
  - 反向连接：内置一个最小的 OneBot 11 反向 WebSocket 服务端，默认监听 `ws://127.0.0.1:3002/`，
    由 QQ 侧主动连入，动作与响应按 `{action, params, echo}` 对应。
- **接口**：`GET /qq/onebot` 返回当前方式与运行状态，`POST /qq/onebot` 保存配置；非法方式、越界端口、
  非 `ws://` / `http://` 地址返回 400。
- **配置文件**：`/data/qq-web-onebot.json`（600），保存后立即生效，切换方式会重建旧的监听或连接。
- **环境变量**：`QQ_OB_URL`、`QQ_OB_REVERSE_HOST`、`QQ_OB_REVERSE_PORT`、`QQ_OB_CONFIG`。
- **增量构建**：新增 `Dockerfile.incremental`，`FROM neronet:2.2.0` 只覆盖 `webui/` 与入口脚本，
  改网页不必重建基础层。

## 修改项

- **升级上游到 NeroNet 2.2.0**：管理界面在 QQ 接入之前即可启动，修复数个高危安全问题，
  OneBot 新增群待办、群设置、批量移出成员、删除好友、QQ 空间评论、临时会话、跨设备文件传输等动作。
- **容器日志**：只在首次启动（数据卷里还没有网页密码配置）时打印一行
  `网页访问密码（仅首次显示）：…`；网页与 NeroNet 运行日志改写数据卷
  `/data/qq-web.log`、`/data/qq-console.log`，不再刷到 `docker logs`。
- **控制台初始密码**：不再打印到容器日志，只写 `/data/neronet-console-initial-password.txt`（600），
  页面「设置」里查看。

## 修复项

- **基础镜像标签覆盖上游**：构建用的基础镜像原与上游同名，会把上游 `2.2.0` 标签覆盖掉，
  改为区分开的 `neronet:2.2.0-base`。

## 兼容与升级

- 从旧版本升级可沿用数据卷：`/data/qq-web-auth.json`（网页密码）继续有效。
- 2.2.0 起网页与 NeroNet 的运行输出不再进 `docker logs`，排查问题请改看数据卷里的
  `/data/qq-web.log` 与 `/data/qq-console.log`。
- 仍只发布 `linux/amd64`；ARM64 需自行用上游 ARM64 基础镜像构建。
