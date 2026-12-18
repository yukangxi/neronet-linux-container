# NeroNet Nginx 反向代理

NeroNet 的控制台和网页登录使用不同的容器端口：控制台为 `5099`，网页服务默认为 `8080`。控制台不支持任意 URL 前缀，建议放在独立主机名或根路径；网页可以放到 `/qq/` 这样的子路径。

## 网页挂载到子路径

下面示例假设容器网页端口映射到宿主机 loopback 的 `18080`。请替换示例主机名、端口和 TLS 证书路径；不要把生产主机的容器名、内部地址、凭据或日志放入仓库。

在 Nginx 的 `http` 配置块中添加一次 WebSocket 连接头映射：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
```

然后在站点配置中使用：

```nginx
server {
    listen 443 ssl;
    server_name qq.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location = /qq {
        return 301 /qq/;
    }

    location ^~ /qq/ {
        # 尾斜线剥离外部 /qq/ 前缀后转发到容器根路径。
        proxy_pass http://127.0.0.1:18080/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Prefix /qq;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_read_timeout 120s;
        client_max_body_size 300m;
        add_header Cache-Control "no-store" always;
    }
}
```

网页资源使用相对路径；安装上传、媒体和 WebSocket 请求也应经由相同子路径。不要在 HTML 中写入从站点根开始的绝对静态资源 URL。

## NeroNet 控制台

将专用主机名或根路径转发到容器 `5099` 端口，并启用 HTTP/1.1 与 WebSocket Upgrade。保留浏览器请求的 Host；如果上游控制台拒绝代理后的跨来源 Origin，可在同源、受访问控制的独立虚拟主机上按需清空 Origin。不要将此控制台放在 `/qq/` 子路径下。

## 检查

```sh
nginx -t
curl -I https://qq.example.com/qq/
```

网页匿名 API 请求返回 401 可能是正常的登录保护响应；用浏览器 HTML 请求确认登录页。容器健康检查只测网页健康端点，不代表 `5099` 控制台已监听。
