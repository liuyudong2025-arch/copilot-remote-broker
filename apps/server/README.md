# Copilot Remote Relay 发布指南

## 1. 生产环境变量

建议基于仓库根目录 `.env.example` 创建 `.env.prod`：

```dotenv
RELAY_PORT=8787
RELAY_TOKEN=请替换为强随机字符串
RELAY_PUBLIC_BASE_URL=https://relay.example.com
RELAY_WS_PUBLIC_URL=wss://relay.example.com/ws
PAIRING_TTL_MS=300000
MOBILE_SESSION_TTL_MS=2592000000
PAIRING_CLIENT_URL=https://miniapp-landing.example.com
```

## 2. 本机进程方式（最简单）

```bash
pnpm --filter @copilot-remote/server release:check
pnpm --filter @copilot-remote/server start
```

建议配合 `pm2` 或 `systemd` 守护进程。

## 3. Docker 方式（推荐）

构建镜像：

```bash
pnpm --filter @copilot-remote/server docker:build
```

运行容器：

```bash
pnpm --filter @copilot-remote/server docker:run
```

## 3.1 Docker Compose（Relay + Nginx，一次启动）

1) 复制生产环境变量模板：

```bash
cp .env.prod.example .env.prod
```

2) 修改 `.env.prod` 中的域名与令牌：

- `RELAY_TOKEN`
- `RELAY_PUBLIC_BASE_URL`
- `RELAY_WS_PUBLIC_URL`
- `PAIRING_CLIENT_URL`

3) 一次启动：

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

4) 健康检查：

```bash
curl http://127.0.0.1/health
```

5) 查看日志：

```bash
docker compose -f docker-compose.prod.yml logs -f relay
docker compose -f docker-compose.prod.yml logs -f nginx
```

6) 停止服务：

```bash
docker compose -f docker-compose.prod.yml down
```

## 4. 反向代理（Nginx/Caddy）

- 对外统一提供 `https://relay.example.com`
- `/ws` 必须开启 WebSocket 升级
- 保留 `X-Forwarded-For` 与 `X-Forwarded-Proto`

## 5. 小程序发布前联调项

- 微信后台添加 `request` 合法域名：`https://relay.example.com`
- 微信后台添加 `socket` 合法域名：`wss://relay.example.com`
- `PAIRING_CLIENT_URL` 指向你的小程序/H5落地页
- `GET /health` 返回 `ok: true`
- 扫码配对、审批、命令执行、文件写入全链路走通

## 6. 上线验收

- 服务重启后 Bridge 能自动重连
- 小程序恢复最近会话可继续使用
- 错误日志中无大量 401/429/5xx
- 配对码过期逻辑生效