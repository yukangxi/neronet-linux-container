# NeroNet Web UI 验证记录

## 当前实现

Web UI 是模块化静态资源：HTML 位于 webui/index.html，样式位于 webui/styles.css，交互分别位于 webui/app.js、webui/login.js 和 webui 下的功能模块。服务端仅在用户主动发起相应安全验证时加载腾讯验证码 SDK。构建上下文排除测试、截图、报告和文档。

功能包含扫码/账号登录、QQ 官方安装包上传与进度、自动登录保护、会话与消息工作台、亮暗 8 套主题、群头像与群主/管理员功能、移动端导航、OneBot/Satori 连接设置、媒体预览、键盘操作、焦点管理和 reduced-motion 支持。QQ 文件、上传和安装大小均使用十进制 MB 显示。

## 验证方法与结果

Node.js 回归需要 Node.js 22 或更新版本以及 `curl`。浏览器测试还需要 Playwright 和 Chromium。如果浏览器不在脚本的默认路径，可以通过 `UI_PLAYWRIGHT` 指定 `playwright-core` 模块的绝对路径，通过 `UI_CHROMIUM` 指定 Chromium 可执行文件。

~~~sh
node --test tests/*.test.mjs
node tests/ui-browser.mjs
~~~

NeroNet 2.3.3 本次验证结果：Node 测试 **43/43 通过**；Chromium / Playwright 浏览器场景 **33/33 通过**，页面 JavaScript 错误为 0。浏览器测试覆盖 375、768、1280、1920px 视口和 8 套主题、横向溢出、登录/二维码、自动登录清理与恢复、QQ 安装包上传、MB 大小与进度、群头像、群主/管理员操作、图片与表情尺寸、媒体、连接设置、键盘交互、mock 消息和内容安全。

所有 API、媒体、QQ 登录和验证码 SDK 请求由 Playwright 本地 mock 拦截；测试消息只写入内存，不连接生产容器、真实 QQ 或腾讯验证服务。[浏览器验证报告](../artifacts/ui-validation/report.json)、[QQ 安装与上传界面截图](../artifacts/ui-validation/qq-install-375-light.png)和其他 PNG 截图保存在同一目录。

## 范围限制

未测试实际 QQ 登录/消息发送、真实腾讯验证码、Safari、真机软键盘、Lighthouse 或 arm64 真机。截图是本地 mock 浏览器验证结果，不是生产账号或真实运行状态。
