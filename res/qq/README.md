# QQ 3.2.36-55539 amd64 离线包

本目录保存离线包的公开元数据。大型 `.deb` 超过 GitHub 普通仓库的 100 MB 单文件限制，不纳入 Git；已通过 [GitHub Release](https://github.com/yukangxi/neronet-linux-container/releases/tag/qq-offline-3.2.36-55539) 附件分发，校验详情见 [机器可读元数据](offline-package.json)。

- 文件：`linuxqq_3.2.36-55539_amd64.deb`
- 软件包：`linuxqq`，版本 `3.2.36-55539`，架构 `amd64`
- 大小：189,593,446 字节
- SHA-256：`1fe79bc980a022f9d0770fd89320773f709dbb796bb10abd3b3dd70ccc2453bd`
- 来源与镜像包校验信息：见[机器可读元数据](offline-package.json)与[更新说明](../../docs/CHANGELOG-QQ-3.2.36-55539.md)

下载并核对 SHA-256 后，可把文件放入容器 `/data/qq-cache/3.2.36-55539/`，再启动容器；启动器仍会按清单校验大小、摘要、Debian 包元数据、版本和架构。也可以在登录网页中上传。**仅把文件放在此仓库目录不会自动进入容器缓存或 Docker 镜像。**

此包是腾讯 QQ 第三方闭源软件，独立于本项目代码与镜像。使用者应遵守腾讯适用的许可与服务条款；此页面不授予额外的再分发权。