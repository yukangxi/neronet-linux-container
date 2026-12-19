# NeroNet Linux 镜像 2.3.1 离线包

适用于无法直接从 GHCR 拉取镜像的环境。离线包由本地 `neronet:2.3.1-qq-web-linux-amd64`、`neronet:2.3.1-qq-web-linux-arm64` 镜像导出。

## 更新日志

- 升级 NeroNet 到 2.3.1，并固定官方发行包摘要。
- 保留 QQ 3.2.36-55539；下载、上传和安装容量提示统一显示 MB。
- 网页 QQ 安装包上传上限设为 300 MB，安装失败可重试。

## 下载

| 架构 | 离线包 |
| --- | --- |
| amd64 | `neronet-2.3.1-linux-amd64.tar.gz` |
| arm64 | `neronet-2.3.1-linux-arm64.tar.gz` |

下载与 SHA-256 见 [SHA256SUMS.txt](SHA256SUMS.txt)，发布地址：[v2.3.1 Release](https://github.com/yukangxi/neronet-linux-container/releases/tag/v2.3.1)。

## 导入

```sh
gzip -dc neronet-2.3.1-linux-amd64.tar.gz | docker load
# arm64 使用 neronet-2.3.1-linux-arm64.tar.gz
docker images | grep 2.3.1-qq-web
```

导入后镜像标签为 `neronet:2.3.1-qq-web-linux-amd64` 或 `neronet:2.3.1-qq-web-linux-arm64`。离线包较大，超过 GitHub 普通 Git 文件限制，因此以 Release 附件分发。
