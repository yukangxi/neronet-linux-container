NeroNet Linux 容器镜像（二次发行版）
=====================================

本仓库是 NeroNet 的下游修改版本，按上游许可 PolyForm Noncommercial License 1.0.0 提供。

上游项目：https://github.com/RinkaSK/NeroNet
上游版本：2.3.1
本镜像版本：2.3.1
Required Notice: Copyright 2026 NeroNet 项目组

许可证全文见仓库根目录的 [LICENSE](../LICENSE)（英文原文，效力优先），中文参考译文见 [LICENSE.zh-CN.md](LICENSE.zh-CN.md)。

分发要求（摘自上游许可）：
- 再分发时（无论原样还是修改后）必须随附许可证全文或其链接；
- 必须保留上面这行 Required Notice 声明；
- 仅限非商业用途（PolyForm Noncommercial 1.0.0 对「非商业目的」的定义见许可原文）。

源码仓库包含的内容：
- Dockerfile、overlay/、webui/、scripts/：本项目自有代码，作为 NeroNet 的衍生作品按同一许可提供。

Git 源码和 Docker 镜像不内嵌的内容：
- NeroNet 本体二进制或 native 组件；
- 腾讯 QQ 客户端及其他闭源二进制；amd64 QQ 离线包拟作为独立 GitHub Release asset 提供，当前上传状态见 `res/qq/offline-package.json`。
- 任何账号、密码、令牌、Cookie、聊天记录等用户数据。

第三方组件（如 AstrBot、qq-bridge）为独立项目，各自按其自身许可提供，与本仓库无隶属关系。
