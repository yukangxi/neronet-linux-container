# QQ 3.2.36-55539 amd64 离线包更新说明

## 发行物

- Debian package：`linuxqq` 3.2.36-55539，`amd64`。
- 文件：`linuxqq_3.2.36-55539_amd64.deb`，189,593,446 字节。
- SHA-256：`1fe79bc980a022f9d0770fd89320773f709dbb796bb10abd3b3dd70ccc2453bd`。
- 来源：腾讯 QQNT 9.9.38 beta 官方下载地址；使用 `dpkg-deb` 核对 package/version/architecture，并与镜像安装清单摘要比对。
- 只提供已验证的 amd64 文件；arm64 安装包未下载验证，本说明不提供 arm64 下载。

## 使用

下载后可放入容器 `/data/qq-cache/3.2.36-55539/`。容器启动器仍会执行 SHA-256、大小、Debian metadata、版本、架构和安装布局校验；不会信任文件名本身。文件也可在网页登录后通过安装卡片上传。

此离线包不打入 Docker 镜像，源码仓库的 `res/qq/` 只保存元数据与说明。由于文件超过 GitHub 普通仓库单文件限制，包已作为独立 [GitHub Release asset](https://github.com/yukangxi/neronet-linux-container/releases/tag/qq-offline-3.2.36-55539) 发布，下载后请核对上列大小与 SHA-256。腾讯 QQ 为第三方闭源软件，使用和分发须遵守其适用许可与服务条款；本项目不授予再分发权限。
