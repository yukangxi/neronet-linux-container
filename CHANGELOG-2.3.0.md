# NeroNet Linux 镜像 2.3.0

2026-12-13 发布，基于 [NeroNet v2.3.0](https://github.com/RinkaSK/NeroNet/releases/tag/v2.3.0)。

[快速开始](README.md#快速开始) · [手动上传 QQ 安装包](docs/qq-manual-install.md) · [镜像清单和摘要](docs/image-optimization.md#ghcr-发布与校验)

## 获取与升级

`ghcr.io/yukangxi/neronet-linux-container:2.3.0` 已发布，支持 `linux/amd64` 和 `linux/arm64`。发布时 `latest` 也已更新到此版本。也可以指定单架构标签 `2.3.0-linux-amd64` 或 `2.3.0-linux-arm64`。

已有 Compose 部署请先备份数据卷，在原项目中将 `image` 更新为上述多架构地址，检查 `NERONET_IMAGE` 是否覆盖了标签，再运行以下命令。

```sh
docker compose pull neronet
docker compose up -d neronet
docker compose logs --tail 100 -f neronet
```

本版移除了 VNC。依赖旧版远程桌面的部署请改用 8080 网页登录，原有 5099 控制台继续可用。

## 新增与改进

- 升级并固定上游 NeroNet 2.3.0 发行包，构建阶段校验官方归档和 SHA-256；保留 Node 处理前后的校验记录。
- QQ 改为运行时按可信清单下载、校验并安装到持久化卷，不把 QQ 二进制或账号登录态打进镜像。新增重试、离线缓存、事务式安装/回滚及旧有效安装保留。
- 新增 [QQ 安装包手动上传指南](docs/qq-manual-install.md)：网络受限时将匹配架构和校验值的官方 deb 放入 /data/qq-cache。
- 移除 VNC/noVNC 服务与依赖，保留 QQ 所需 Xvfb、GTK、GBM/Mesa、中文字体、二维码与截图工具；精简运行时镜像。
- 完善原生组件的版本校验、迁移和权限处理；服务降至非 root UID/GID 后运行，不递归修改数据卷内容。
- 网页端拆分为模块化资源，提供 QQ 扫码/账号登录、主题、会话与消息视图、媒体展示、OneBot/Satori 连接设置及移动端适配。
- 汇总网页、QQ、NeroNet 与数据卷日志，并加强启动检查和健康状态反馈。
- 统一镜像标签为 neronet:<版本>-linux-<架构>，例如 neronet:2.3.0-linux-amd64 和 neronet:2.3.0-linux-arm64；构建变量可追加 -runtime-base 或 -distribution 后缀。

## 兼容性和数据

- /data、/opt/QQ、/opt/neronet/NeroNet/native 均须使用持久化卷。升级镜像时沿用已有卷；不要把包含 QQ 登录态和凭据的数据卷发布到公共仓库或镜像仓库。
- 5099 仍是 NeroNet 原生控制台；OneBot 服务、令牌及外部客户端接入仍在该控制台配置。
- linux/arm64 镜像可构建并完成隔离检查，但 QQ 登录仍须在真实 arm64 设备上验证。
- 本版本仅限非商业用途；完整许可和 Required Notice 见仓库根目录的许可文件。

## 验证

测试命令和具体结果见 [UI 验证说明](docs/ui-validation.md) 与 [镜像优化说明](docs/image-optimization.md)。构建脚本会检查镜像架构、网页资源可读性、上游原生组件完整性和 VNC 移除结果。
