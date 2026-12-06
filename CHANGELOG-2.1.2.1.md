# NeroNet 2.1.2.1 更新说明（Linux 容器 · 网页登录版）

- 上游版本：NeroNet 2.1.2，版本号沿用上游并追加 `.1`，标明这是下游修订、不是官方发布
- 镜像标签：`ghcr.io/yukangxi/neronet-linux-container:2.1.2.1`（`:latest` 同步）
- 平台：`linux/amd64`
- 仓库形态：本版本起仓库只提供叠加层与 `Dockerfile`，不再分发 QQ 客户端

## 新增功能

- **完整内置网页端**：扫码登录、账号密码登录、本机记录一键登录、新设备验证二维码，
  以及登录后的会话列表与聊天界面。
- **访问密码保护**：scrypt 哈希 + HMAC 签名 Cookie；首次启动生成初始密码并写入
  `/data/webui-initial-password.txt`（600），在「设置」里改密成功后自动删除，并写 `.webui-password-changed` 标记。
- **设置面板**：查看访问地址与初始密码、修改访问密码；入口只在进入聊天界面后出现。
- **控制台初始密码**：数据卷里没有 `bot/config/webui.json` 时生成 12 位密码，经环境变量
  `NERONET_WEBUI_BOOTSTRAP_PASSWORD` 交给上游控制台，同时写 `/data/neronet-console-initial-password.txt`（600）；
  服务端按上游同一 scrypt 参数比对哈希，密码改过即视为非首次登录，自动删文件并在页面隐藏。
- **接口**：`/qq/info`、`/qq/initial`、`/qq/console-initial`、`/qq/passwd`。
- **子路径反向代理**：按 `X-Forwarded-Prefix` 决定 Cookie 的 `Path`，支持 `https://域名/qq/` 这类入口。

## 修改项

- 启动日志精简为一行（地址 + 初始密码文件位置），不再把访问密码明文写进容器日志或 `/data/qq-web.log`。
- 全站文案精简，去掉「内核 / 通道」等内部术语，错误提示统一为中文。
- 删除设置页里拼出的管理端地址：那是容器端口 5099，宿主侧并不在该端口，且为明文 HTTP。
- 上游控制台只保存 `passwordHash` / `passwordSalt`、无明文可读，因此页面改为只展示首次生成的初始密码，
  密码改过后显示「已删除」。

## 修复项

- **扫码登录不出码**：`/qr.json` 以前只读登录代理落盘的二维码文件，没码就返回 `none`，页面也不会主动取码。
  现在无码或已过期时由服务端调用内核取码接口、等文件落盘后再返回，页面首次打开也自动取一次。
- **账密登录新设备验证「请求失败」**：验证码改为与本次登录轮次绑定（`verifyGen`），
  重新提交密码后上一轮的验证码与轮询立即作废，弹窗里的「换一张二维码」强制换新码。
- **设置按钮隐藏失效**：`[hidden]` 被 `.icon-btn` / `.bar` 的 `display` 覆盖，补 `[hidden]{display:none !important}`。

## 已知限制

- 仅 `linux/amd64`。
- 登录成功后网页里的会话与发送只是辅助视图，协议端仍由 NeroNet 自带控制台负责。
- 初始密码文件只在首次生成时存在，删除后无法从容器内恢复，只能在页面改密。
