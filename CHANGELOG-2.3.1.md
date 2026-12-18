# NeroNet Linux 镜像 2.3.1

基于 [NeroNet v2.3.1 正式发行版](https://github.com/RinkaSK/NeroNet/releases/tag/v2.3.1)。

## 更新

- 升级上游到 2.3.1，构建时按官方 `SHA256SUMS.txt` 校验 amd64、arm64、Docker 包和 LGPL FFmpeg 归档。
- 保留 QQ 3.2.36-55539；网页文件大小、上传进度、QQ 下载日志、空间不足提示和安装大小统一显示十进制 MB。
- QQ 上传上限设为 300 MB，4 MB 图片限制与页面显示一致。
- 更新 Compose 默认镜像标签和本地构建默认版本。

## 官方发行摘要

| 发行包 | SHA-256 |
| --- | --- |
| `NeroNet-2.3.1-linux-x64-with-node.tar.gz` | `49567096f944f450a65a65b63cfb12bb897753e5b61db01d35cc5a0f456a0db9` |
| `NeroNet-2.3.1-linux-arm64-with-node.tar.gz` | `98bf39744006b278027304df990fbf43861e7bb54053fc2f4cc39d3e502aac49` |
| `NeroNet-2.3.1-docker.zip` | `d10ddd40f2eb51b62435f88dc109a38028ffc53b221b6a41cc1ace9d3ef2a7da` |
| `ffmpeg-lgpl-linux-x64.tar.gz` | `bcfbcac20f2c6c6babf27251eadabf17edbba3fb56c3d01c63af8e572df53761` |
| `ffmpeg-lgpl-linux-arm64.tar.gz` | `a81344de09174572dafc3725f7043bc98046e19995544df601f934e30537d345` |

## 本地构建与测试

- 构建完成：amd64，镜像 `neronet:2.3.1-qq-web-linux-amd64`，镜像 ID `sha256:68e242592832bbaf79d9fa444869f64de835b8128141ffa9efc55339430a85fa`，大小 1,038,401,705 字节；arm64，镜像 `neronet:2.3.1-qq-web-linux-arm64`，镜像 ID `sha256:6b37096ff855e20391557e52d3a3c7c33c5b0289f5637aa19be2b83e4478fbd9`，大小 1,038,579,662 字节。
- 构建检查确认版本、架构、发行摘要、运行时网页文件权限和 native ABI 9 完整性。
- arm64 构建在 QEMU 环境完成；QQ 尚未完成真实 arm64 设备上的登录验收。
- 在测试容器 `q18quuegzmgeuc` 的现有 `/data`、QQ 和 native 卷上启动后，健康检查为 healthy，网页健康接口返回 HTTP 200；QQ 3.2.36-55539 已从卷中沿用，启动时跳过下载。
- Node 回归 40/40 通过，Chromium 网页验证 29/29 通过。
- GHCR 单架构镜像已发布：amd64 manifest `sha256:68e242592832bbaf79d9fa444869f64de835b8128141ffa9efc55339430a85fa`，arm64 manifest `sha256:6b37096ff855e20391557e52d3a3c7c33c5b0289f5637aa19be2b83e4478fbd9`。
- 多架构标签 `2.3.1` 与 `latest` 均验证为 OCI image index，摘要 `sha256:617e9c9351573bb0ec863a0048a1bf13d22498fe42306cf1872bb1db412c084f`，包含 `linux/amd64` 和 `linux/arm64`。
- 构建、镜像大小、官方发行摘要与 GHCR manifest 的机器可读记录见 [构建结果](artifacts/image-build-result-2.3.1.json)。

## 镜像标签

- amd64：`neronet:2.3.1-linux-amd64`
- arm64：`neronet:2.3.1-linux-arm64`
