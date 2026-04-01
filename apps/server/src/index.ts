import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import {
  ApprovalRequestPayload,
  ApprovalResponsePayload,
  ChatRequestPayload,
  ChatResponsePayload,
  DeviceInfo,
  ExecutionLogPayload,
  HandshakePayload,
  PairingCreatePayload,
  PairingExchangePayload,
  PairingExchangeResultPayload,
  PairingSessionPayload,
  RELAY_EVENT,
  RelayEnvelope
} from "@copilot-remote/shared";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const port = Number(process.env.RELAY_PORT ?? 8787);
const relayToken = process.env.RELAY_TOKEN ?? "replace-me";
const pairingTtlMs = Number(process.env.PAIRING_TTL_MS ?? 5 * 60 * 1000);
const mobileSessionTtlMs = Number(process.env.MOBILE_SESSION_TTL_MS ?? 30 * 24 * 60 * 60 * 1000);
const publicBaseUrl = process.env.RELAY_PUBLIC_BASE_URL ?? `http://localhost:${port}`;
const publicWsUrl = process.env.RELAY_WS_PUBLIC_URL ?? `${publicBaseUrl.replace(/^http/i, "ws")}/ws`;
const pairingClientUrl = process.env.PAIRING_CLIENT_URL;

type BridgeConnection = {
  socket: WebSocket;
  info: DeviceInfo;
};

type PendingRequest = {
  mobileSocket: WebSocket;
  bridgeId: string;
  createdAt: number;
};

type PairingRecord = {
  targetId: string;
  targetName?: string;
  targetPlatform?: string;
  expiresAt: number;
};

type MobileSessionRecord = {
  targetId: string;
  expiresAt: number;
};

const pairingSchema = z.object({
  targetId: z.string().trim().min(1).optional()
});

const pairingExchangeSchema = z.object({
  code: z.string().trim().min(4)
});

const bridgeSockets = new Map<string, BridgeConnection>();
const pendingByRequestId = new Map<string, PendingRequest>();
const pairingsByCode = new Map<string, PairingRecord>();
const mobileSessionsByToken = new Map<string, MobileSessionRecord>();
const socketTargetBySocket = new WeakMap<WebSocket, string | undefined>();

function buildClientPairUrl(code: string, targetId: string, targetName?: string): string {
  if (!pairingClientUrl) {
    return `${publicBaseUrl}/pair/${code}`;
  }

  const url = new URL(pairingClientUrl);
  url.searchParams.set("code", code);
  url.searchParams.set("relay", publicBaseUrl);
  url.searchParams.set("targetId", targetId);
  if (targetName) {
    url.searchParams.set("targetName", targetName);
  }
  return url.toString();
}

app.get("/health", (_req, res) => {
  cleanupExpiredState();
  res.json({
    ok: true,
    bridgeCount: bridgeSockets.size,
    bridges: listBridgeDevices()
  });
});

app.get("/dashboard", (req, res) => {
  cleanupExpiredState();

  const token = getRequestToken(req);
  if (token !== relayToken) {
    res.status(401).type("html").send(`<!doctype html><html lang="zh-CN"><body style="font-family:sans-serif;padding:32px"><h1>未授权</h1><p>请从 VS Code 插件打开此页面，或在地址后附加正确的 token。</p></body></html>`);
    return;
  }

  const devices = listBridgeDevices();
  const devicesMarkup = devices.length > 0
    ? devices.map((device) => `
      <button class="device-card" data-target-id="${escapeHtml(device.clientId)}">
        <div class="device-name">${escapeHtml(device.clientName)}</div>
        <div class="device-meta">${escapeHtml(device.clientId)}</div>
        <div class="device-meta">${escapeHtml(device.platform ?? "unknown")}</div>
      </button>
    `).join("")
    : `<div class="empty">当前没有在线的 VS Code Bridge。请先在电脑上启动插件并连接 Broker。</div>`;

  res.type("html").send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Copilot Remote Broker</title>
  <style>
    body { margin: 0; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: linear-gradient(180deg, #09111f, #0f172a); color: #f8fafc; }
    .shell { max-width: 1080px; margin: 0 auto; padding: 32px 20px 48px; }
    .hero { margin-bottom: 24px; }
    .hero h1 { margin: 0 0 8px; font-size: 36px; }
    .hero p { margin: 0; color: #a8b3c7; }
    .grid { display: grid; grid-template-columns: 1.2fr .8fr; gap: 20px; }
    .card { background: rgba(15, 23, 42, .92); border: 1px solid #23324f; border-radius: 20px; padding: 20px; box-shadow: 0 12px 32px rgba(0,0,0,.24); }
    .section-title { margin: 0 0 16px; font-size: 18px; }
    .device-list { display: grid; gap: 12px; }
    .device-card { width: 100%; text-align: left; border: 1px solid #29406a; background: #111b31; color: #f8fafc; border-radius: 16px; padding: 16px; cursor: pointer; }
    .device-card.active { border-color: #4f7cff; background: #132347; box-shadow: 0 0 0 1px #4f7cff inset; }
    .device-name { font-size: 18px; font-weight: 700; margin-bottom: 8px; }
    .device-meta { color: #9bb0d2; font-size: 13px; }
    .empty { color: #a8b3c7; background: #101827; border: 1px dashed #334155; border-radius: 16px; padding: 16px; }
    .actions { display: grid; gap: 12px; }
    .primary { border: none; border-radius: 14px; padding: 14px 16px; background: #4f7cff; color: #fff; font-size: 16px; cursor: pointer; }
    .primary:disabled { opacity: .45; cursor: not-allowed; }
    .muted { color: #9bb0d2; font-size: 14px; }
    .result { display: none; margin-top: 16px; padding: 16px; border-radius: 16px; background: #101827; border: 1px solid #2b3c66; }
    .result.visible { display: block; }
    .code { font-size: 32px; font-weight: 800; letter-spacing: 2px; margin: 12px 0; }
    .field { display: grid; gap: 8px; margin-top: 12px; }
    .field input { width: 100%; border-radius: 12px; border: 1px solid #334155; background: #0b1221; color: #fff; padding: 12px 14px; box-sizing: border-box; }
    .link-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
    .ghost { border: 1px solid #39508f; border-radius: 12px; padding: 10px 14px; background: transparent; color: #dbe7ff; cursor: pointer; }
    .hint { margin-top: 12px; color: #a8b3c7; font-size: 13px; line-height: 1.6; }
    @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <div class="shell">
    <div class="hero">
      <h1>Copilot Remote Broker</h1>
      <p>选择一台在线电脑，立即生成一个短期有效的扫码配对链接，交给微信小程序或 H5 客户端使用。</p>
    </div>
    <div class="grid">
      <section class="card">
        <h2 class="section-title">在线设备</h2>
        <div class="device-list" id="device-list">${devicesMarkup}</div>
      </section>
      <section class="card">
        <h2 class="section-title">生成配对</h2>
        <div class="actions">
          <button class="primary" id="create-button" ${devices.length === 0 ? "disabled" : ""}>为所选设备生成配对码</button>
          <div class="muted" id="selection-text">${devices[0] ? `当前默认：${escapeHtml(devices[0].clientName)}` : "暂无可选设备"}</div>
        </div>
        <div class="result" id="result-panel">
          <div class="muted">配对码</div>
          <div class="code" id="result-code"></div>
          <div class="muted" id="result-expire"></div>
          <div class="field">
            <label for="result-link">配对链接</label>
            <input id="result-link" readonly />
          </div>
          <div class="link-row">
            <button class="ghost" id="copy-code">复制配对码</button>
            <button class="ghost" id="copy-link">复制链接</button>
            <button class="ghost" id="open-link">打开链接</button>
          </div>
        </div>
        <div class="hint">提示：若配置了 <code>PAIRING_CLIENT_URL</code>，链接会直接打开你的 H5/小程序落地页；否则会打开 Broker 的默认配对说明页。</div>
      </section>
    </div>
  </div>
  <script>
    const relayToken = ${JSON.stringify(token)};
    const deviceButtons = Array.from(document.querySelectorAll('.device-card'));
    const createButton = document.getElementById('create-button');
    const selectionText = document.getElementById('selection-text');
    const resultPanel = document.getElementById('result-panel');
    const resultCode = document.getElementById('result-code');
    const resultExpire = document.getElementById('result-expire');
    const resultLink = document.getElementById('result-link');
    const copyCode = document.getElementById('copy-code');
    const copyLink = document.getElementById('copy-link');
    const openLink = document.getElementById('open-link');
    const params = new URLSearchParams(window.location.search);
    let selectedTargetId = params.get('targetId') || deviceButtons[0]?.dataset.targetId || '';

    function syncSelection() {
      deviceButtons.forEach((button) => button.classList.toggle('active', button.dataset.targetId === selectedTargetId));
      const active = deviceButtons.find((button) => button.dataset.targetId === selectedTargetId);
      if (selectionText) {
        selectionText.textContent = active ? '当前选择：' + (active.querySelector('.device-name')?.textContent || selectedTargetId) : '暂无可选设备';
      }
    }

    deviceButtons.forEach((button) => {
      button.addEventListener('click', () => {
        selectedTargetId = button.dataset.targetId || '';
        syncSelection();
      });
    });

    syncSelection();

    async function createPairing() {
      if (!selectedTargetId) return;
      createButton.disabled = true;
      createButton.textContent = '生成中...';
      try {
        const response = await fetch('/api/pairings?token=' + encodeURIComponent(relayToken), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetId: selectedTargetId })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(typeof payload === 'string' ? payload : JSON.stringify(payload));
        resultPanel.classList.add('visible');
        resultCode.textContent = payload.code;
        resultExpire.textContent = '有效期至：' + payload.expiresAt;
        resultLink.value = payload.pairUrl;
      } catch (error) {
        alert(error instanceof Error ? error.message : String(error));
      } finally {
        createButton.disabled = false;
        createButton.textContent = '为所选设备生成配对码';
      }
    }

    createButton?.addEventListener('click', createPairing);
    copyCode?.addEventListener('click', async () => { if (resultCode.textContent) await navigator.clipboard.writeText(resultCode.textContent); });
    copyLink?.addEventListener('click', async () => { if (resultLink.value) await navigator.clipboard.writeText(resultLink.value); });
    openLink?.addEventListener('click', () => { if (resultLink.value) window.open(resultLink.value, '_blank'); });
  </script>
</body>
</html>`);
});

app.get("/api/devices", requireRelayToken, (_req, res) => {
  cleanupExpiredState();
  res.json({ devices: listBridgeDevices() });
});

app.post("/api/pairings", requireRelayToken, (req, res) => {
  cleanupExpiredState();

  const parsed = pairingSchema.safeParse(req.body satisfies PairingCreatePayload);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid-body" });
    return;
  }

  const targetId = resolveTargetBridgeId(parsed.data.targetId);
  if (!targetId) {
    res.status(409).json({
      error: bridgeSockets.size === 0 ? "bridge-offline" : "target-required",
      bridges: listBridgeDevices()
    });
    return;
  }

  const code = randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase();
  const expiresAt = Date.now() + pairingTtlMs;
  const bridgeInfo = bridgeSockets.get(targetId)?.info;
  pairingsByCode.set(code, {
    targetId,
    targetName: bridgeInfo?.clientName,
    targetPlatform: bridgeInfo?.platform,
    expiresAt
  });

  const payload: PairingSessionPayload = {
    code,
    targetId,
    targetName: bridgeInfo?.clientName,
    targetPlatform: bridgeInfo?.platform,
    relayUrl: publicWsUrl,
    relayHttpBase: publicBaseUrl,
    pairUrl: buildClientPairUrl(code, targetId, bridgeInfo?.clientName),
    expiresAt: new Date(expiresAt).toISOString()
  };

  res.json(payload);
});

app.post("/api/pairings/exchange", (req, res) => {
  cleanupExpiredState();

  const parsed = pairingExchangeSchema.safeParse(req.body satisfies PairingExchangePayload);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid-body" });
    return;
  }

  const code = parsed.data.code.toUpperCase();
  const pairing = pairingsByCode.get(code);
  if (!pairing) {
    res.status(404).json({ error: "pairing-not-found" });
    return;
  }

  if (pairing.expiresAt <= Date.now()) {
    pairingsByCode.delete(code);
    res.status(410).json({ error: "pairing-expired" });
    return;
  }

  if (!bridgeSockets.has(pairing.targetId)) {
    res.status(409).json({ error: "target-offline", targetId: pairing.targetId });
    return;
  }

  const token = randomUUID();
  const expiresAt = Date.now() + mobileSessionTtlMs;
  mobileSessionsByToken.set(token, { targetId: pairing.targetId, expiresAt });
  pairingsByCode.delete(code);

  const payload: PairingExchangeResultPayload = {
    targetId: pairing.targetId,
    targetName: pairing.targetName,
    targetPlatform: pairing.targetPlatform,
    relayUrl: publicWsUrl,
    relayHttpBase: publicBaseUrl,
    token,
    expiresAt: new Date(expiresAt).toISOString()
  };

  res.json(payload);
});

app.get("/pair/:code", (req, res) => {
  cleanupExpiredState();
  const code = String(req.params.code ?? "").toUpperCase();
  const pairing = pairingsByCode.get(code);
  if (!pairing) {
    res.status(404).type("html").send(`<!doctype html><html><body><h1>配对已失效</h1><p>请重新生成二维码。</p></body></html>`);
    return;
  }

  const expiresAt = new Date(pairing.expiresAt).toLocaleString("zh-CN", { hour12: false });
  const openClientUrl = buildClientPairUrl(code, pairing.targetId, pairing.targetName);
  res.type("html").send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Copilot Remote 配对</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 24px; background: #0b1020; color: #fff; }
    .card { max-width: 640px; margin: 0 auto; background: #151b2f; border-radius: 16px; padding: 24px; box-shadow: 0 12px 32px rgba(0,0,0,.25); }
    .code { font-size: 28px; font-weight: 700; letter-spacing: 2px; margin: 16px 0; }
    .muted { color: #b7c1d6; }
    .pill { display: inline-block; padding: 6px 10px; border-radius: 999px; background: #24304d; margin-right: 8px; }
    .actions { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 20px; }
    .button { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 16px; border-radius: 999px; text-decoration: none; font-weight: 600; }
    .button-primary { background: #4f7cff; color: #fff; }
    .button-ghost { border: 1px solid #39508f; color: #dbe7ff; }
    .hint { margin-top: 16px; line-height: 1.7; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Copilot Remote 扫码配对</h1>
    <p class="muted">把这个链接交给移动端或小程序，换取一个仅绑定到当前设备的临时访问令牌。</p>
    <div class="pill">目标设备：${escapeHtml(pairing.targetName ?? pairing.targetId)}</div>
    <div class="pill">设备 ID：${escapeHtml(pairing.targetId)}</div>
    ${pairing.targetPlatform ? `<div class="pill">平台：${escapeHtml(pairing.targetPlatform)}</div>` : ""}
    <div class="pill">到期：${escapeHtml(expiresAt)}</div>
    <div class="code">${escapeHtml(code)}</div>
    <p class="muted">客户端拿到此链接后，请调用 <code>POST /api/pairings/exchange</code> 并提交上面的 code。</p>
    <div class="actions">
      <a class="button button-primary" href="${escapeHtml(openClientUrl)}">打开配对客户端</a>
      <a class="button button-ghost" href="${escapeHtml(publicBaseUrl)}">打开 Broker 首页</a>
    </div>
    <p class="muted hint">如果你使用的是微信小程序或 H5 落地页，这个链接已经自动带上配对码和 Broker 地址，扫码后通常无需再手动输入。</p>
  </div>
</body>
</html>`);
});

const server = createServer(app);
const wsServer = new WebSocketServer({ server, path: "/ws" });

function send(ws: WebSocket, message: RelayEnvelope): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function extractToken(authHeader: string | string[] | undefined, url: URL): string | undefined {
  const headerValue = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const bearer = headerValue?.startsWith("Bearer ") ? headerValue.slice("Bearer ".length) : undefined;
  return bearer ?? url.searchParams.get("token") ?? undefined;
}

function getRequestToken(req: express.Request): string | undefined {
  return extractToken(req.headers.authorization, new URL(req.originalUrl, publicBaseUrl));
}

function requireRelayToken(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const token = getRequestToken(req);
  if (token !== relayToken) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  next();
}

function listBridgeDevices(): DeviceInfo[] {
  return [...bridgeSockets.values()]
    .map((item) => item.info)
    .sort((a, b) => a.clientName.localeCompare(b.clientName));
}

function resolveTargetBridgeId(explicitTargetId?: string): string | undefined {
  if (explicitTargetId && bridgeSockets.has(explicitTargetId)) {
    return explicitTargetId;
  }

  if (bridgeSockets.size === 1) {
    return bridgeSockets.keys().next().value;
  }

  return undefined;
}

function cleanupExpiredState(): void {
  const now = Date.now();

  for (const [code, pairing] of pairingsByCode.entries()) {
    if (pairing.expiresAt <= now) {
      pairingsByCode.delete(code);
    }
  }

  for (const [token, session] of mobileSessionsByToken.entries()) {
    if (session.expiresAt <= now) {
      mobileSessionsByToken.delete(token);
    }
  }
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

wsServer.on("connection", (socket, req) => {
  const requestUrl = new URL(req.url ?? "", `http://${req.headers.host ?? "localhost"}`);
  const token = extractToken(req.headers.authorization, requestUrl);
  cleanupExpiredState();

  const mobileSession = token ? mobileSessionsByToken.get(token) : undefined;
  const hasRelayAccess = token === relayToken;

  if (!hasRelayAccess && !mobileSession) {
    socket.close(1008, "Unauthorized");
    return;
  }

  const clientId = randomUUID();
  let role: HandshakePayload["role"] | undefined;
  let bridgeId: string | undefined;

  socket.on("message", (raw) => {
    try {
      const parsed = JSON.parse(raw.toString()) as RelayEnvelope;

      if (parsed.type === RELAY_EVENT.HANDSHAKE) {
        const payload = parsed.payload as HandshakePayload;
        role = payload.role;
        if (role === "bridge") {
          if (!hasRelayAccess) {
            socket.close(1008, "Unauthorized bridge");
            return;
          }

          bridgeId = payload.clientId;
          bridgeSockets.set(payload.clientId, {
            socket,
            info: {
              clientId: payload.clientId,
              clientName: payload.clientName ?? payload.clientId,
              role,
              connectedAt: new Date().toISOString(),
              platform: payload.platform
            }
          });
        } else if (role === "mobile") {
          socketTargetBySocket.set(socket, payload.targetId ?? mobileSession?.targetId);
        }
        send(socket, {
          type: RELAY_EVENT.STATUS,
          payload: { ok: true, role, clientId }
        });
        return;
      }

      if (parsed.type === RELAY_EVENT.CHAT_REQUEST && role === "mobile") {
        const payload = parsed.payload as ChatRequestPayload;
        const targetId = resolveTargetBridgeId(payload.targetId ?? socketTargetBySocket.get(socket));
        const bridgeSocket = targetId ? bridgeSockets.get(targetId)?.socket : undefined;

        if (!bridgeSocket || bridgeSocket.readyState !== WebSocket.OPEN || !targetId) {
          send(socket, {
            type: RELAY_EVENT.CHAT_RESPONSE,
            payload: {
              requestId: payload.requestId,
              text:
                bridgeSockets.size === 0
                  ? "Bridge 未连接，请先在目标机器启动 VS Code Bridge 扩展。"
                  : "存在多个在线 Bridge，请指定 targetId 或通过扫码配对绑定目标设备。",
              done: true,
              error: bridgeSockets.size === 0 ? "bridge-offline" : "target-required"
            } satisfies ChatResponsePayload
          });
          return;
        }

        pendingByRequestId.set(payload.requestId, {
          mobileSocket: socket,
          bridgeId: targetId,
          createdAt: Date.now()
        });
        send(bridgeSocket, {
          type: RELAY_EVENT.CHAT_REQUEST,
          payload: {
            ...payload,
            targetId
          }
        });
        return;
      }

      if (parsed.type === RELAY_EVENT.CHAT_RESPONSE && role === "bridge") {
        const payload = parsed.payload as ChatResponsePayload;
        const pending = pendingByRequestId.get(payload.requestId);
        if (pending) {
          send(pending.mobileSocket, {
            type: RELAY_EVENT.CHAT_RESPONSE,
            payload
          });
          if (payload.done) {
            pendingByRequestId.delete(payload.requestId);
          }
        }
        return;
      }

      if (parsed.type === RELAY_EVENT.APPROVAL_REQUEST && role === "bridge") {
        const payload = parsed.payload as ApprovalRequestPayload;
        const pending = pendingByRequestId.get(payload.requestId);
        if (pending) {
          send(pending.mobileSocket, {
            type: RELAY_EVENT.APPROVAL_REQUEST,
            payload
          });
        }
        return;
      }

      if (parsed.type === RELAY_EVENT.APPROVAL_RESPONSE && role === "mobile") {
        const payload = parsed.payload as ApprovalResponsePayload;
        const pending = pendingByRequestId.get(payload.requestId);
        const bridgeSocket = pending ? bridgeSockets.get(pending.bridgeId)?.socket : undefined;
        if (bridgeSocket && bridgeSocket.readyState === WebSocket.OPEN) {
          send(bridgeSocket, {
            type: RELAY_EVENT.APPROVAL_RESPONSE,
            payload
          });
        }
        return;
      }

      if (parsed.type === RELAY_EVENT.EXECUTION_LOG && role === "bridge") {
        const payload = parsed.payload as ExecutionLogPayload;
        const pending = pendingByRequestId.get(payload.requestId);
        if (pending) {
          send(pending.mobileSocket, {
            type: RELAY_EVENT.EXECUTION_LOG,
            payload
          });
        }
      }
    } catch {
      send(socket, {
        type: RELAY_EVENT.STATUS,
        payload: { ok: false, message: "Invalid message format" }
      });
    }
  });

  socket.on("close", () => {
    if (bridgeId) {
      const current = bridgeSockets.get(bridgeId);
      if (current?.socket === socket) {
        bridgeSockets.delete(bridgeId);
      }
    }
    if (role === "mobile") {
      for (const [requestId, pending] of pendingByRequestId.entries()) {
        if (pending.mobileSocket === socket) {
          pendingByRequestId.delete(requestId);
        }
      }
    }
  });
});

server.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`Relay server listening on http://localhost:${port}`);
});
