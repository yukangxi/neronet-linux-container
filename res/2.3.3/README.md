# NeroNet Linux 镜像 2.3.3 离线包

适用于无法直接从 GHCR 拉取镜像的环境。离线包由本地 `neronet:2.3.3-qq-web-linux-amd64`、`neronet:2.3.3-qq-web-linux-arm64` 镜像导出。

## 更新日志

- 升级 NeroNet 到 2.3.3，并固定官方发行包摘要。
- QQ 自动下载预算延长到 10 分钟，安装锁等待延长到 5 分钟；网页上传安装包请求超时提高到 20 分钟。
- 修复自动登录重启 QQ 崩溃问题；自研网页新增群头像、群主 / 管理员操作、图片表情尺寸优化、8 套主题并移除毛玻璃。
- 正式部署采用根路径原生控制台 + `/QQ/` 自研登录网页。
- 详细更新见 [2.3.3 更新说明](../../docs/CHANGELOG-2.3.3.md)。

## 下载

| 架构 | 离线包 | SHA-256 |
| --- | --- | --- |
| amd64 | `neronet-2.3.3-linux-amd64.tar.gz` | `2eea8794b93de956a48f4629a1538f2630d3b60f2fd528e9b7d70838a2bc330b` |
| arm64 | `neronet-2.3.3-linux-arm64.tar.gz` | `9b2e2a2beeecc66fa477c511814f51c964dd16ccd15c314da9476a5938c72b37` |

下载与校验见 [SHA256SUMS.txt](SHA256SUMS.txt)，发布地址：[v2.3.3 Release](https://github.com/yukangxi/neronet-linux-container/releases/tag/v2.3.3)。

## 导入

```sh
gzip -dc neronet-2.3.3-linux-amd64.tar.gz | docker load
# arm64 使用 neronet-2.3.3-linux-arm64.tar.gz
docker images | grep 2.3.3-qq-web
```

导入后镜像标签为 `neronet:2.3.3-qq-web-linux-amd64` 或 `neronet:2.3.3-qq-web-linux-arm64`。离线包较大，以 Release 附件分发。
