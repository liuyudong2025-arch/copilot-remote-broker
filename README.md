# Copilot Remote Broker Deploy

这个目录只包含 Broker / Relay 部署所需文件，可直接上传到服务器。

## 目录说明

- `apps/server`：Broker 服务源码
- `packages/shared`：Broker 依赖的共享协议包
- `deploy/nginx/relay.conf`：Nginx 反向代理配置
- `deploy/nginx/relay.host.conf`：宿主机 Nginx 首次签证配置
- `deploy/nginx/relay.host-ssl.conf`：宿主机 Nginx + Let's Encrypt 配置示例
- `docker-compose.prod.yml`：`relay + nginx` 一键启动
- `.env.prod.example`：生产环境变量模板

## 推荐部署方式

### 1. 准备环境变量

复制一份生产环境变量：

```bash
cp .env.prod.example .env.prod
```

至少改这几个值：

- `RELAY_TOKEN`
- `RELAY_PUBLIC_BASE_URL`
- `RELAY_WS_PUBLIC_URL`
- `PAIRING_CLIENT_URL`

### 2. 启动

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

### 3. 查看状态

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f relay
docker compose -f docker-compose.prod.yml logs -f nginx
```

### 4. 健康检查

```bash
curl http://127.0.0.1/health
```

## 需要开放的端口

- `80`：当前 compose 默认开放

如果你后面要上 HTTPS，建议服务器前面再挂证书，或者把 Nginx 改成 443。

## 主机 Nginx + SSL（推荐）

如果你的域名是 `copilot-relay.suimugame.com`，建议不要直接在 compose 里的 Nginx 上折腾证书，而是使用宿主机 Nginx 做 HTTPS 终止：

1. 让 Relay 保持监听 `127.0.0.1:8787`
2. 先使用 [deploy/nginx/relay.host.conf](deploy/nginx/relay.host.conf) 作为首次站点模板
3. 证书签发完成后，再切换成 [deploy/nginx/relay.host-ssl.conf](deploy/nginx/relay.host-ssl.conf)
4. 在服务器执行：

```bash
mkdir -p /var/www/certbot
sudo cp deploy/nginx/relay.host.conf /etc/nginx/sites-available/copilot-relay.conf
sudo ln -sf /etc/nginx/sites-available/copilot-relay.conf /etc/nginx/sites-enabled/copilot-relay.conf
sudo nginx -t
sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/certbot -d copilot-relay.suimugame.com
sudo cp deploy/nginx/relay.host-ssl.conf /etc/nginx/sites-available/copilot-relay.conf
sudo nginx -t
sudo systemctl reload nginx
```

5. 验证：

```bash
curl https://copilot-relay.suimugame.com/health
```

如果返回健康信息，就说明 `HTTPS` 代理已通；`/ws` 会由同一个 Nginx 配置转发为 `WSS`。

## 重要提醒

- `/ws` 必须支持 WebSocket Upgrade
- `RELAY_PUBLIC_BASE_URL` 和 `RELAY_WS_PUBLIC_URL` 必须和你的公网域名一致
- 微信小程序要把 `https` / `wss` 域名加入后台白名单
