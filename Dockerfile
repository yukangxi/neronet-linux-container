# ============================================================
# NeroNet 2.2.0 —— 在 NeroNet 2.2.0 之上增加「网页扫码 / 账密登录」的二次发行镜像
#
# 上游项目：https://github.com/RinkaSK/NeroNet  （PolyForm Noncommercial License 1.0.0）
# Required Notice: Copyright 2026 NeroNet 项目组
#
# 基础镜像不随本仓库分发（其中含 QQ 客户端，许可不允许再分发）。
# 请先按上游说明用 NeroNet-2.2.0-docker.zip 构建出 NeroNet 2.2.0 镜像，
# 再以它的标签作为 BASE_IMAGE 构建本镜像：
#
# 基础镜像要与本镜像区分开，否则会覆盖上游 2.2.0 的标签：
#
#   docker build -t neronet:2.2.0-base ./NeroNet-2.2.0-docker
#   docker build --build-arg BASE_IMAGE=neronet:2.2.0-base -t neronet:2.2.0 .
#
# 只想用不构建：ghcr.io/yukangxi/neronet-linux-container:2.2.0
# ============================================================
ARG BASE_IMAGE=neronet:2.2.0-base
FROM ${BASE_IMAGE}

LABEL org.opencontainers.image.title="NeroNet Linux (with web UI)"
LABEL org.opencontainers.image.version="2.2.0"
LABEL org.opencontainers.image.source="https://github.com/yukangxi/neronet-linux-container"
LABEL org.opencontainers.image.upstream="https://github.com/RinkaSK/NeroNet"
LABEL org.opencontainers.image.licenses="PolyForm-Noncommercial-1.0.0"
LABEL org.opencontainers.image.description="NeroNet 2.2.0 + 网页扫码/账密登录。Required Notice: Copyright 2026 NeroNet 项目组"

ENV NERONET_LOCAL_BUILD=2.2.0 \
    QQ_WEB_PORT=8080 \
    QQ_WEB_ROOT=/opt/neronet-web \
    QQ_DATA=/data

USER root

# 登录增强：把 QQ 资源目录的 package.json 入口指到自己的钩子，
# 钩子跑完探针后原样 require 原来的 application.asar 入口。
# 不改 asar、不改 native 组件，QQ 自身行为不变。
COPY overlay/probe.js /opt/neronet-probe/probe.js
COPY overlay/agent.js /opt/neronet-login/agent.js
COPY overlay/qrgen.js /opt/neronet-login/qrgen.js
COPY overlay/hook.js /opt/QQ/resources/app/zz_hook.js
RUN cp /opt/QQ/resources/app/package.json /opt/QQ/resources/app/package.json.orig \
 && sed -i 's#"main": "./application.asar/app_launcher/index.js"#"main": "./zz_hook.js"#' \
      /opt/QQ/resources/app/package.json \
 && grep -q '"./zz_hook.js"' /opt/QQ/resources/app/package.json

# 网页服务（Node 由容器自带的运行时提供，不额外安装）
COPY webui/ /opt/neronet-web/
COPY scripts/entrypoint-web.sh /usr/local/bin/neronet-web-entry
RUN chmod 755 /usr/local/bin/neronet-web-entry \
 && chmod -R a+rX /opt/neronet-web

USER neronet

EXPOSE 8080 5099 3000 3001 5900
VOLUME ["/data", "/opt/QQ"]

ENTRYPOINT ["/usr/local/bin/neronet-web-entry"]
