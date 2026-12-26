# syntax=docker/dockerfile:1.7
# NeroNet 2.3.3：校验官方下载、运行时 QQ、保留媒体的无 VNC 精简镜像。
# Required Notice: Copyright 2026 NeroNet 项目组
ARG BASE_IMAGE=ubuntu:24.04
ARG NERONET_VERSION=2.3.3

# 下载/解包工具和压缩包只存在于构建阶段。发布版本与 SHA-256 都固定，支持同架构镜像。
FROM ${BASE_IMAGE} AS release-files
ARG TARGETARCH
ARG NERONET_VERSION
ARG NERONET_ARCHIVE_URL
ARG NERONET_ARCHIVE_SHA256
ARG NERONET_DOCKER_SHA256
ARG FFMPEG_VARIANT=lgpl
ARG FFMPEG_ARCHIVE_URL
ARG FFMPEG_ARCHIVE_SHA256
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip libstdc++6 \
 && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) release_arch=x64; release_ff_sha=bcfbcac20f2c6c6babf27251eadabf17edbba3fb56c3d01c63af8e572df53761; \
        case "${NERONET_VERSION}" in \
          2.3.1) release_app_sha=49567096f944f450a65a65b63cfb12bb897753e5b61db01d35cc5a0f456a0db9; release_docker_sha=d10ddd40f2eb51b62435f88dc109a38028ffc53b221b6a41cc1ace9d3ef2a7da ;; \
          2.3.3) release_app_sha=e1d2b7cf71d01660b5951d617a1de662ca59828ae1d891046e8d23e95871f736; release_docker_sha=5e467c52f2c5d51de5ec056cf33e9bf164d937c3b97d1fe93b8f2d7e09f88a89 ;; \
          *) release_app_sha=''; release_docker_sha='' ;; \
        esac ;; \
      arm64) release_arch=arm64; release_ff_sha=a81344de09174572dafc3725f7043bc98046e19995544df601f934e30537d345; \
        case "${NERONET_VERSION}" in \
          2.3.1) release_app_sha=98bf39744006b278027304df990fbf43861e7bb54053fc2f4cc39d3e502aac49; release_docker_sha=d10ddd40f2eb51b62435f88dc109a38028ffc53b221b6a41cc1ace9d3ef2a7da ;; \
          2.3.3) release_app_sha=00c60efaa5aad09e0e8c3d046c9576c5639017e071ab759a07dc61da61492215; release_docker_sha=5e467c52f2c5d51de5ec056cf33e9bf164d937c3b97d1fe93b8f2d7e09f88a89 ;; \
          *) release_app_sha=''; release_docker_sha='' ;; \
        esac ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    if [ -n "${release_app_sha}" ] && [ -n "${release_docker_sha}" ]; then \
      app_sha="${NERONET_ARCHIVE_SHA256:-$release_app_sha}"; \
      docker_sha="${NERONET_DOCKER_SHA256:-$release_docker_sha}"; \
      ff_sha="${FFMPEG_ARCHIVE_SHA256:-$release_ff_sha}"; \
    else \
      if [ -z "${NERONET_ARCHIVE_SHA256:-}" ] || [ -z "${NERONET_DOCKER_SHA256:-}" ]; then \
        echo 'Versions without pinned hashes require NERONET_ARCHIVE_SHA256 and NERONET_DOCKER_SHA256' >&2; exit 1; \
      fi; \
      app_sha="${NERONET_ARCHIVE_SHA256}"; docker_sha="${NERONET_DOCKER_SHA256}"; \
      ff_sha="${FFMPEG_ARCHIVE_SHA256:-}"; \
      if [ "${FFMPEG_VARIANT}" = lgpl ] && [ -z "$ff_sha" ]; then echo 'Unpinned LGPL builds require FFMPEG_ARCHIVE_SHA256' >&2; exit 1; fi; \
    fi; \
    base_url="https://github.com/RinkaSK/NeroNet/releases/download/v${NERONET_VERSION}"; \
    app_url="${NERONET_ARCHIVE_URL:-${base_url}/NeroNet-${NERONET_VERSION}-linux-${release_arch}-with-node.tar.gz}"; \
    curl -fL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 -o /tmp/app.tar.gz "$app_url"; \
    printf '%s  /tmp/app.tar.gz\n' "${NERONET_ARCHIVE_SHA256:-$app_sha}" | sha256sum -c -; \
    mkdir -p /out/NeroNet /out/bin /out/ffmpeg; \
    tar -xzf /tmp/app.tar.gz --strip-components=1 -C /out/NeroNet; \
    printf '{"version":"%s","arch":"%s","sha256":"%s"}\n' "${NERONET_VERSION}" "${TARGETARCH}" "${NERONET_ARCHIVE_SHA256:-$app_sha}" > /out/NeroNet/build-info.json; \
    curl -fL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 -o /tmp/docker.zip "${base_url}/NeroNet-${NERONET_VERSION}-docker.zip"; \
    printf '%s  /tmp/docker.zip\n' "${docker_sha}" | sha256sum -c -; \
    unzip -q /tmp/docker.zip -d /tmp/docker-release; \
    cp "/tmp/docker-release/NeroNet-${NERONET_VERSION}-docker/neronet-entrypoint.sh" /out/bin/neronet-entrypoint; \
    cp "/tmp/docker-release/NeroNet-${NERONET_VERSION}-docker/neronet-login-qr.sh" /out/bin/neronet-login-qr; \
    sed -i 's@qqArguments:\["--no-sandbox"\]@qqArguments:["--no-sandbox",...(process.env.NERONET_QQ_EXTRA_ARGS??"").split(" ").filter(Boolean)]@' /out/bin/neronet-entrypoint; \
    grep -q NERONET_QQ_EXTRA_ARGS /out/bin/neronet-entrypoint; \
    chmod 755 /out/bin/* /out/NeroNet/node; \
    case "${FFMPEG_VARIANT}" in \
      lgpl) \
        ff_url="${FFMPEG_ARCHIVE_URL:-${base_url}/ffmpeg-lgpl-linux-${release_arch}.tar.gz}"; \
        curl -fL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 -o /tmp/ffmpeg.tar.gz "$ff_url"; \
        printf '%s  /tmp/ffmpeg.tar.gz\n' "${FFMPEG_ARCHIVE_SHA256:-$ff_sha}" | sha256sum -c -; \
        tar -xzf /tmp/ffmpeg.tar.gz --strip-components=1 -C /out/ffmpeg; \
        chmod 755 /out/ffmpeg/ffmpeg ;; \
      distribution) ;; \
      *) echo 'FFMPEG_VARIANT must be lgpl or distribution' >&2; exit 1 ;; \
    esac; \
    /out/NeroNet/scripts/test-neronet.sh > /dev/null; \
    mv /out/NeroNet/native /out/native-dist; \
    mkdir /out/NeroNet/native

# 保持已校验下载层的缓存；仅移除官方入口的 VNC 段，格式变化时构建立刻失败。
RUN set -eu; \
    entry=/out/bin/neronet-entrypoint; \
    grep -q '^# 2\. VNC for logging in to QQ\.' "$entry"; \
    sed -i '/^# 2\. VNC/,/^fi$/d; s/, VNC for the login//; s/^# 3\. QQ:/# 2. QQ:/; s/^# 4\. Deployment/# 3. Deployment/; s/^# 5\. NeroNet\..*/# 4. NeroNet starts QQ; log in through the web UI./' "$entry"; \
    if grep -Eiq 'vnc|5900|6080' "$entry"; then echo 'Unexpected VNC code remains in upstream entrypoint' >&2; exit 1; fi; \
    bash -n "$entry"

# 只在构建阶段剥离 Node 调试/静态符号，保留动态导出与原始上游校验记录。
RUN <<'SH'
set -eu
apt-get update
apt-get install -y --no-install-recommends binutils
cp /out/NeroNet/SHA256SUMS.txt /out/NeroNet/SHA256SUMS.upstream.txt
strip --strip-unneeded /out/NeroNet/node
/out/NeroNet/node <<'JS'
const fs = require("node:fs"), { createHash } = require("node:crypto");
const root = "/out/NeroNet/";
const sums = fs.readFileSync(root + "SHA256SUMS.upstream.txt", "utf8");
const nodeLine = /^[a-f0-9]{64} [ *]node$/m;
const original = sums.match(nodeLine);
if (!original) throw new Error("Missing upstream Node checksum");
const sha256 = createHash("sha256").update(fs.readFileSync(root + "node")).digest("hex");
fs.writeFileSync(root + "SHA256SUMS.txt", sums.replace(nodeLine, sha256 + " *node"));
const infoFile = root + "build-info.json";
const info = JSON.parse(fs.readFileSync(infoFile, "utf8"));
info.node = { strip: "--strip-unneeded", upstreamSha256: original[0].slice(0, 64), sha256 };
fs.writeFileSync(infoFile, JSON.stringify(info) + "\n");
JS
cp -a /out/native-dist/. /out/NeroNet/native/
/out/NeroNet/scripts/test-neronet.sh > /dev/null
rm -rf /out/NeroNet/native
mkdir /out/NeroNet/native
SH

FROM ${BASE_IMAGE} AS runtime-base
ARG NERONET_VERSION
ARG FFMPEG_VARIANT=lgpl
LABEL org.opencontainers.image.title="NeroNet Linux (with web UI)" \
      org.opencontainers.image.version="${NERONET_VERSION}-runtime-qq" \
      org.opencontainers.image.source="https://github.com/yukangxi/neronet-linux-container" \
      org.opencontainers.image.upstream="https://github.com/RinkaSK/NeroNet" \
      org.opencontainers.image.licenses="PolyForm-Noncommercial-1.0.0" \
      org.opencontainers.image.description="NeroNet ${NERONET_VERSION}, verified runtime QQ download. Required Notice: Copyright 2026 NeroNet 项目组"
ENV DEBIAN_FRONTEND=noninteractive \
    LANG=zh_CN.UTF-8 \
    LC_ALL=zh_CN.UTF-8 \
    TZ=Asia/Shanghai \
    HOME=/data/home \
    DISPLAY=:99 \
    NERONET_VERSION=${NERONET_VERSION} \
    NERONET_LOCAL_BUILD=${NERONET_VERSION}-runtime-qq \
    QQ_WEB_PORT=8080 \
    QQ_WEB_ROOT=/opt/neronet-web \
    QQ_DATA=/data \
    QQ_BOOTSTRAP_TOOLS=/opt/neronet-tools \
    QQ_VERSION=3.2.36-55539

# 保留 QQ 所需 GBM/Mesa/LLVM、Xvfb、GTK 和原生扫码工具，移除 VNC 及冗余图标主题。
# distribution 变体保留 Ubuntu FFmpeg/ffprobe 及其额外编码器；默认使用官方 LGPL FFmpeg。
RUN set -eu; \
    printf 'path-exclude=/usr/share/man/*\npath-exclude=/usr/share/info/*\npath-exclude=/usr/share/lintian/*\npath-exclude=/usr/share/icons/Humanity*/*\npath-exclude=/usr/share/icons/ubuntu-mono-*/*\npath-exclude=/usr/share/icons/LoginIcons/*\npath-exclude=/usr/share/fonts/opentype/noto/NotoSerifCJK-*.ttc\n' > /etc/dpkg/dpkg.cfg.d/01-neronet-runtime; \
    apt-get update; \
    media_packages=''; \
    case "$FFMPEG_VARIANT" in lgpl) ;; distribution) media_packages=ffmpeg ;; *) exit 1 ;; esac; \
    apt-get install -y --no-install-recommends \
      ca-certificates curl tzdata locales xvfb dbus-x11 fonts-noto-cjk procps \
      xdotool imagemagick zbar-tools qrencode xdg-utils \
      libgbm1 libnss3 libxss1 libxtst6 libuuid1 libatspi2.0-0 \
      libasound2t64 libpulse0 libgtk-3-0t64 libnotify4 libsecret-1-0 libatk-bridge2.0-0t64 \
      $media_packages; \
    sed -i 's/^# *zh_CN.UTF-8/zh_CN.UTF-8/' /etc/locale.gen; \
    locale-gen; \
    rm -rf /usr/share/i18n /var/lib/apt/lists/* /var/cache/apt/*; \
    (userdel --remove ubuntu 2>/dev/null || true); \
    useradd --create-home --uid 1000 neronet; \
    mkdir -p /data /opt/QQ /opt/neronet-login /opt/neronet-probe /opt/neronet-tools; \
    chown neronet:neronet /data /opt/QQ

COPY --from=release-files /out/NeroNet/ /opt/neronet/NeroNet/
COPY --from=release-files /out/native-dist/ /opt/neronet/native-dist/
COPY --from=release-files /out/bin/ /usr/local/bin/
COPY --from=release-files /out/ffmpeg/ /opt/neronet-ffmpeg/
RUN set -eu; \
    chown neronet:neronet /opt/neronet/NeroNet/native; \
    if [ "$FFMPEG_VARIANT" = lgpl ]; then ln -s /opt/neronet-ffmpeg/ffmpeg /usr/local/bin/ffmpeg; fi; \
    ffmpeg -hide_banner -version > /dev/null

# 将昂贵、稳定的下载与系统依赖缓存为独立 target，网页改动只重建下面的小层。
FROM runtime-base AS final
COPY overlay/probe.js /opt/neronet-probe/probe.js
COPY overlay/agent.js /opt/neronet-login/agent.js
COPY overlay/login-guard.js /opt/neronet-login/login-guard.js
COPY overlay/qrgen.js /opt/neronet-login/qrgen.js
COPY overlay/hook.js /opt/neronet-login/hook.js
COPY --chmod=644 qq-versions.json /opt/neronet-tools/qq-versions.json
COPY --chmod=644 scripts/qq-bootstrap.mjs /opt/neronet-tools/qq-bootstrap.mjs
COPY --chmod=644 scripts/neronet-entrypoint.mjs /opt/neronet-tools/neronet-entrypoint.mjs
COPY --chmod=755 scripts/log-forwarder.mjs /usr/local/bin/neronet-log-forwarder
COPY --chmod=755 scripts/entrypoint-web.sh /usr/local/bin/neronet-web-entry
COPY --chmod=755 scripts/install-qq-deb.sh /usr/local/bin/install-qq-deb
# COPY 的权限同时作用于目录；保留目录执行位，避免降权后 EACCES。
COPY --chmod=755 webui/ /opt/neronet-web/

# 仅入口初始化升级所需 native 文件与挂载点，随后 setpriv 永久降权为 UID 1000。
USER root
EXPOSE 8080 5099 3000 3001
VOLUME ["/data", "/opt/QQ", "/opt/neronet/NeroNet/native"]
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
  CMD ["/opt/neronet/NeroNet/node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/usr/local/bin/neronet-web-entry"]
