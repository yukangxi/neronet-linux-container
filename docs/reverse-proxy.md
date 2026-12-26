# NeroNet Nginx 反向代理

NeroNet 的两个端口职责不同：

- `5099`：NeroNet 原生控制台，使用从站点根开始的绝对资源路径，只能挂在域名根路径或独立主机名。
- `8080`：本项目自研的网页登录与消息工作台，支持挂在 `/QQ/` 子路径。

推荐部署映射：

| 外部路径 | 上游容器端口 |
| --- | --- |
| `https://<域名>/` | `127.0.0.1:<控制台端口>`（如 15090，对应容器 5099） |
| `https://<域名>/QQ/` | `127.0.0.1:<网页端口>`（如 18080，对应容器 8080） |
| `/QQ`、`/qq`、`/qq/` | 301 到 `/QQ/` |

## 网页挂载到 /QQ/ 子路径

在 Nginx 的 `http` 配置块中确保存在 WebSocket 映射：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
```

站点配置示例（请替换主机名、端口与证书路径）：

```nginx
server {
    listen 80;
    listen [::]:80;
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name qq.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    client_max_body_size 320m;

    # 保留 ACME 验证路径（如使用 HTTP-01 续期）
    location ^~ /.well-known/acme-challenge/ { try_files $uri =404; }

    # 自研网页：8080，剥离 /QQ/ 前缀
    location = /QQ { return 301 https://$host/QQ/; }
    location = /qq { return 301 https://$host/QQ/; }
    location = /qq/ { return 301 https://$host/QQ/; }
    location ^~ /QQ/ {
        proxy_pass http://127.0.0.1:18080/;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Real-Port $remote_port;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Port $server_port;
        proxy_set_header X-Forwarded-Prefix /QQ/;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_cache off;
        proxy_request_buffering off;
        proxy_connect_timeout 60s;
        proxy_read_timeout 900s;
        proxy_send_timeout 900s;
        send_timeout 900s;
    }

    # NeroNet 原生控制台：5099，根路径
    location ^~ / {
        proxy_pass http://127.0.0.1:15090;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Real-Port $remote_port;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Port $server_port;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_cache off;
        proxy_request_buffering off;
        proxy_connect_timeout 60s;
        proxy_read_timeout 900s;
        proxy_send_timeout 900s;
        send_timeout 900s;
    }
}
```

要点：

- 尾斜线 `proxy_pass http://127.0.0.1:18080/;` 会剥离 `/QQ/` 前缀；自研网页使用相对路径与 `BASE = new URL(".", location.href).pathname` 自动适配子路径。
- `X-Forwarded-Prefix /QQ/` 让服务端把登录 Cookie 的 `Path` 设为 `/QQ/`，避免与原生控制台 Cookie 混杂。
- Nginx location 区分大小写，因此必须显式把 `/qq`、`/qq/` 也重定向到 `/QQ/`。
- 保留 WebSocket Upgrade、关闭代理缓冲，并给 SSE / 大上传留出足够超时与 `client_max_body_size`。
- 如果站点在 CDN / 边缘代理后面：回源可能使用 HTTP 或 HTTPS，站点需同时监听 80 与 443 并做相同转发。

## CDN / 边缘代理注意事项

- 登录、注册、API、SSE、二维码截图等动态路径必须绕过缓存；仅静态资源可设置长缓存。
- 大体积 QQ 安装包的上传限制由边缘代理服务商控制；超过限制时应改用源站本机入口或独立上传方式。

## 检查

```sh
nginx -t
curl -I https://qq.example.com/
curl -I https://qq.example.com/QQ/
```

网页匿名请求返回 401 / 登录页属于正常保护；控制台根路径应返回 NeroNet HTML。容器健康检查只测网页健康端点，不代表 `5099` 控制台已监听或 QQ 已登录。
