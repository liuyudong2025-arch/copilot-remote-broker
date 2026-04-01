export type RelayRole = "mobile" | "bridge";
export type RequestMode = "chat" | "command" | "file";

export interface DeviceInfo {
  clientId: string;
  clientName: string;
  role: RelayRole;
  connectedAt: string;
  platform?: string;
}

export interface RelayEnvelope<T = unknown> {
  type: string;
  payload: T;
}

export interface ChatRequestPayload {
  requestId: string;
  prompt: string;
  context?: string;
  targetId?: string;
  model?: string;
  toolsEnabled?: boolean;
  mode?: RequestMode;
  filePath?: string;
  fileContent?: string;
}

export interface ChatResponsePayload {
  requestId: string;
  text: string;
  done: boolean;
  error?: string;
}

export interface ApprovalRequestPayload {
  requestId: string;
  approvalId: string;
  title: string;
  message: string;
  actionLabel: string;
  kind?: RequestMode;
  choices?: Array<{
    id: string;
    label: string;
    description?: string;
  }>;
}

export interface ApprovalResponsePayload {
  requestId: string;
  approvalId: string;
  approved: boolean;
  selectedChoiceId?: string;
}

export interface ExecutionLogPayload {
  requestId: string;
  level: "info" | "stdout" | "stderr";
  text: string;
  done?: boolean;
}

export interface HandshakePayload {
  role: RelayRole;
  clientId: string;
  clientName?: string;
  platform?: string;
  targetId?: string;
}

export interface PairingCreatePayload {
  targetId?: string;
}

export interface PairingSessionPayload {
  code: string;
  targetId: string;
  targetName?: string;
  targetPlatform?: string;
  relayUrl: string;
  relayHttpBase: string;
  pairUrl: string;
  expiresAt: string;
}

export interface PairingExchangePayload {
  code: string;
}

export interface PairingExchangeResultPayload {
  targetId: string;
  targetName?: string;
  targetPlatform?: string;
  relayUrl: string;
  relayHttpBase: string;
  token: string;
  expiresAt: string;
}

export const RELAY_EVENT = {
  HANDSHAKE: "handshake",
  CHAT_REQUEST: "chat.request",
  CHAT_RESPONSE: "chat.response",
  APPROVAL_REQUEST: "approval.request",
  APPROVAL_RESPONSE: "approval.response",
  EXECUTION_LOG: "execution.log",
  STATUS: "status"
} as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeUrl(url: string): string | null {
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function renderInlineMarkdown(markdown: string): string {
  return markdown
    .split(/(`[^`]+`)/g)
    .filter(Boolean)
    .map((part) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        return `<code style="padding:2px 6px;border-radius:6px;background:#0f172a;color:#cfe0ff;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(part.slice(1, -1))}</code>`;
      }

      let html = escapeHtml(part);
      html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_match, label: string, url: string) => {
        const safeUrl = sanitizeUrl(url);
        if (!safeUrl) {
          return escapeHtml(label);
        }
        return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer" style="color:#8fb3ff;text-decoration:underline;">${escapeHtml(label)}</a>`;
      });
      return html.replace(/\n/g, "<br/>");
    })
    .join("");
}

export function renderMarkdownHtml(markdown: string): string {
  const source = markdown.replace(/\r\n/g, "\n").trim();
  if (!source) {
    return "";
  }

  const lines = source.split("\n");
  const html: string[] = [];

  for (let index = 0; index < lines.length;) {
    const line = lines[index] ?? "";

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const codeFence = line.match(/^```([\w-]+)?\s*$/);
    if (codeFence) {
      const language = codeFence[1];
      const block: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index] ?? "")) {
        block.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) {
        index += 1;
      }
      html.push(`<pre style="margin:0 0 12px;padding:14px 16px;border-radius:12px;background:#0f172a;border:1px solid #334155;overflow:auto;"><code>${language ? `<span style="display:block;margin-bottom:8px;color:#8fb3ff;font-size:12px;">${escapeHtml(language)}</span>` : ""}${escapeHtml(block.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const fontSize = Math.max(28 - level * 2, 18);
      html.push(`<h${level} style="margin:0 0 12px;font-size:${fontSize}px;line-height:1.4;color:#f8fafc;">${renderInlineMarkdown(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      html.push('<hr style="border:none;border-top:1px solid #334155;margin:12px 0;"/>');
      index += 1;
      continue;
    }

    const unordered = line.match(/^[-*+]\s+(.*)$/);
    if (unordered) {
      const items: string[] = [];
      while (index < lines.length) {
        const match = (lines[index] ?? "").match(/^[-*+]\s+(.*)$/);
        if (!match) {
          break;
        }
        items.push(`<li style="margin:0 0 6px;">${renderInlineMarkdown(match[1])}</li>`);
        index += 1;
      }
      html.push(`<ul style="margin:0 0 12px;padding-left:22px;color:inherit;">${items.join("")}</ul>`);
      continue;
    }

    const ordered = line.match(/^\d+\.\s+(.*)$/);
    if (ordered) {
      const items: string[] = [];
      while (index < lines.length) {
        const match = (lines[index] ?? "").match(/^\d+\.\s+(.*)$/);
        if (!match) {
          break;
        }
        items.push(`<li style="margin:0 0 6px;">${renderInlineMarkdown(match[1])}</li>`);
        index += 1;
      }
      html.push(`<ol style="margin:0 0 12px;padding-left:22px;color:inherit;">${items.join("")}</ol>`);
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      const content: string[] = [];
      while (index < lines.length) {
        const match = (lines[index] ?? "").match(/^>\s?(.*)$/);
        if (!match) {
          break;
        }
        content.push(match[1]);
        index += 1;
      }
      html.push(`<blockquote style="margin:0 0 12px;padding:10px 14px;border-left:3px solid #4f7cff;background:rgba(79,124,255,0.08);border-radius:0 12px 12px 0;">${renderInlineMarkdown(content.join("\n"))}</blockquote>`);
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      if (!current.trim() || /^(#{1,6})\s+/.test(current) || /^```/.test(current) || /^[-*+]\s+/.test(current) || /^\d+\.\s+/.test(current) || /^>\s?/.test(current) || /^(-{3,}|\*{3,}|_{3,})\s*$/.test(current.trim())) {
        break;
      }
      paragraph.push(current);
      index += 1;
    }
    html.push(`<p style="margin:0 0 12px;line-height:1.75;color:inherit;">${renderInlineMarkdown(paragraph.join("\n"))}</p>`);
  }

  return html.join("");
}
