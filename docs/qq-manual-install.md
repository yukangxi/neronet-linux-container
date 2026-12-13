# QQ 自动下载失败时，如何手动上传安装包

适用于 NeroNet Linux 2.3.0。只要能在另一台电脑下载官方 QQ 安装包，就可以将它传到 Docker 主机，放入原容器的持久化缓存。启动器会校验并安装 QQ，无需在宿主机运行 `dpkg -i`。离线安装完成后，登录 QQ 和收发消息仍需要网络。

## 1. 确认容器架构

下文使用[仓库的 Compose 配置](../docker-compose.yml)和默认容器名 `neronet`。如果还没创建容器，在 Compose 项目目录执行 `docker compose create neronet`。已经创建或正在反复重启的容器可直接执行下面的命令。容器名不同的，请修改 `CONTAINER`。

~~~sh
CONTAINER=neronet
IMAGE=$(docker container inspect --format '{{.Image}}' "$CONTAINER")
docker image inspect --format '{{.Os}}/{{.Architecture}}' "$IMAGE"
~~~

按输出中的 `amd64` 或 `arm64` 选择文件，下载电脑的架构不影响选择。使用其他版本镜像时，请以该镜像内的 `/opt/neronet-tools/qq-versions.json` 为准。

## 2. 下载官方 deb 并传到 Docker 主机

当前[版本清单](../qq-versions.json)指定 QQ **3.2.36-55173**，构建号 `261202`。点击表中的文件名下载腾讯官方安装包。

| 架构 | 官方下载 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| `amd64` | [QQ_3.2.36_261202_amd64_01.deb](https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.38/release/94678ac2/QQ_3.2.36_261202_amd64_01.deb) | 189,027,264 | `a294bfa86aa1c660734a061301ee3fe39b3349d707cd27f7bbaf0cb3d6621ec9` |
| `arm64` | [QQ_3.2.36_261202_arm64_01.deb](https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.38/release/94678ac2/QQ_3.2.36_261202_arm64_01.deb) | 210,101,232 | `e2d1d25df57ff4c705f95f479f2bbb14be6478a5d3e092bd9de475ec68d2eb80` |

如果直链返回 HTTP 403 或超时，可在另一台能访问腾讯的电脑上打开 [QQ Linux 官网](https://im.qq.com/index/#/linux)，选择对应架构的 deb。官网可能已经更新版本。如果 SHA-256 与表中不同，请使用与手中安装包匹配的镜像和清单，改文件名无法通过校验。

用 SFTP 或 SCP 把文件传到运行 Docker 的服务器，保留原文件名。例如在下载电脑上执行以下命令，将 `user@host` 换成实际的 SSH 用户和主机。arm64 请换成表中的 arm64 文件。

~~~sh
scp QQ_3.2.36_261202_amd64_01.deb user@host:~/
~~~

也可以直接在 Docker 主机上下载。请不要把安装包、登录数据或日志提交到仓库。

## 3. 校验、写入缓存并启动

在 Docker 主机上进入安装包所在目录，运行以下整段命令。示例使用 Linux shell 和 `sha256sum`。它会先从容器所用镜像读取文件名与校验值，校验失败会在停机前退出。成功后会短暂停止原容器，使用同一镜像的临时容器写入原来的 `/data` 卷，再启动原容器。已有的登录数据和其他卷会保留。

~~~sh
(
  set -eu
  CONTAINER=neronet
  RUN_AS=1000:1000
  IMAGE=$(docker container inspect --format '{{.Image}}' "$CONTAINER")
  ARCH=$(docker image inspect --format '{{.Architecture}}' "$IMAGE")
  case "$ARCH" in amd64|arm64) ;; *) echo "不支持的架构 $ARCH" >&2; exit 1 ;; esac
  FILE=QQ_3.2.36_261202_${ARCH}_01.deb
  SHA=$(docker run --rm --pull=never --network none \
    --entrypoint /opt/neronet/NeroNet/node "$IMAGE" -p '
      const pkg = require("/opt/neronet-tools/qq-versions.json").arch[process.argv[1]];
      if (pkg.filename !== process.argv[2]) throw Error("文件名与镜像清单不符");
      pkg.sha256' "$ARCH" "$FILE")
  printf '%s  %s\n' "$SHA" "$FILE" | sha256sum -c -

  docker stop --timeout 40 "$CONTAINER"
  docker run --rm -i --pull=never --network none --volumes-from "$CONTAINER" \
    --entrypoint /bin/sh "$IMAGE" -ec '
      dir=/data/qq-cache
      test ! -L "$dir"
      mkdir -p "$dir"
      chown "$2" "$dir"
      tmp=$(mktemp "$dir/.upload.XXXXXX")
      cat > "$tmp"
      printf "%s  %s\n" "$3" "$tmp" | sha256sum -c -
      chown "$2" "$tmp"
      chmod 0644 "$tmp"
      mv -T "$tmp" "$dir/$1"
    ' sh "$FILE" "$RUN_AS" "$SHA" < "$FILE"
  docker start "$CONTAINER"
)
~~~

- 默认运行用户为 `1000:1000`。自定义了 `NERONET_UID` 和 `NERONET_GID` 时，把 `RUN_AS` 改为对应的 `UID:GID`。
- 如果自定义了 `QQ_DATA` 或 `QQ_DEB_CACHE_DIR`，把 `dir` 改成实际的持久化缓存目录。默认先找 `/data/qq-cache/<文件名>`，再找 `/data/qq-cache/3.2.36-55173/<文件名>`，均不可用时才尝试网络下载。
- 使用面板或绑定目录时，也可以先停止容器，将校验通过的文件直接上传到 `/data` 对应宿主机目录下的 `qq-cache/`，确保运行用户能读取文件，再启动容器。不要把 deb 放在 `/opt/QQ` 或镜像构建目录里。

## 4. 查看结果

~~~sh
docker logs --tail 100 -f neronet
~~~

| 日志或现象 | 处理方式 |
| --- | --- |
| `QQ 离线缓存校验通过`，随后出现 `QQ 安装完成` | 安装成功。等网页服务启动后打开登录页。 |
| `QQ 已就绪`，提示跳过下载 | 已有同版本的有效安装，可以继续使用。 |
| `QQ 缓存不可用` 或又开始网络下载 | 检查文件名、架构、大小、SHA-256 和读取权限。安装器也会验证 Debian 包名、版本与架构。请重新下载不匹配的包，保留原清单和校验值。 |
| 空间不足 | 清单要求至少 1500 MiB 可用空间。额外解包空间以日志为准，分卷时分别检查 `/data` 和 `/opt/QQ`。 |
| 上传中断或启动失败 | 处理报错后重新执行第 3 步。如果安装器运行失败，可检查 `/data/qq-download-error.json`。对外分享日志前请遮盖密码、账号和令牌。 |

[返回快速开始](../README.md#快速开始)
