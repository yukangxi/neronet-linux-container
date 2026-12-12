# ============================================================
# NeroNet 2.2.2 —— 在 NeroNet 2.2.2 之上增加「网页扫码 / 账密登录」的二次发行镜像
#
# 上游项目：https://github.com/RinkaSK/NeroNet  （PolyForm Noncommercial License 1.0.0）
# Required Notice: Copyright 2026 NeroNet 项目组
#
# 基础镜像不随本仓库分发（其中含 QQ 客户端，许可不允许再分发）。
# 请先按上游说明用 NeroNet-2.2.2-docker.zip 构建出 NeroNet 2.2.2 镜像，
# 再以它的标签作为 BASE_IMAGE 构建本镜像：
#
# 基础镜像要与本镜像区分开，否则会覆盖上游 2.2.2 的标签：
#
#   docker build -t neronet:2.2.2-base ./NeroNet-2.2.2-docker
#   docker build --build-arg BASE_IMAGE=neronet:2.2.2-base -t neronet:2.2.2 .
#
# 只想用不构建：ghcr.io/yukangxi/neronet-linux-container:2.2.2
# ============================================================
ARG BASE_IMAGE=neronet:2.2.2-base
FROM ${BASE_IMAGE}

ARG NERONET_VERSION=2.2.2

LABEL org.opencontainers.image.title="NeroNet Linux (with web UI)"
LABEL org.opencontainers.image.version="${NERONET_VERSION}"
LABEL org.opencontainers.image.source="https://github.com/yukangxi/neronet-linux-container"
LABEL org.opencontainers.image.upstream="https://github.com/RinkaSK/NeroNet"
LABEL org.opencontainers.image.licenses="PolyForm-Noncommercial-1.0.0"
LABEL org.opencontainers.image.description="NeroNet ${NERONET_VERSION} + 网页扫码/账密登录。Required Notice: Copyright 2026 NeroNet 项目组"

ENV NERONET_LOCAL_BUILD=${NERONET_VERSION} \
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

# 可选：给 QQ 追加启动参数。上游入口写死 qqArguments 只有 --no-sandbox，
# 这里允许用环境变量 NERONET_QQ_EXTRA_ARGS 追加（空格分隔），默认行为不变。
# 例如在 QEMU 里模拟 arm64 时 QQ 的 GPU 子进程起不来，需要：
#   NERONET_QQ_EXTRA_ARGS="--no-zygote --in-process-gpu --disable-dev-shm-usage"
RUN sed -i 's@qqArguments:\["--no-sandbox"\]@qqArguments:["--no-sandbox",...(process.env.NERONET_QQ_EXTRA_ARGS??"").split(" ").filter(Boolean)]@' /usr/local/bin/neronet-entrypoint \
 && grep -q NERONET_QQ_EXTRA_ARGS /usr/local/bin/neronet-entrypoint

USER neronet

EXPOSE 8080 5099 3000 3001 5900
# native 目录单独做卷：2.2.2 用 /proc/<pid>/maps 的 inode+设备号判断 QQ 是否加载了
# 组件，overlayfs 下镜像层文件的 stat 设备号与 maps 不一致会导致误判、反复重启 QQ。
# 卷里的文件与 maps 记录在同一底层文件系统，比对即可命中，且路径仍在 /opt/neronet 下。
VOLUME ["/data", "/opt/QQ", "/opt/neronet/NeroNet/native"]

ENTRYPOINT ["/usr/local/bin/neronet-web-entry"]
