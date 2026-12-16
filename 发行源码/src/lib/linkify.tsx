import type { ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * 公告正文里的网址识别。
 *
 * v13.2.1：运营在公告里写「前往 xxx.com 下载」时，用户得自己复制粘贴到浏览器，
 * 现在直接渲染成可点链接，点了用系统默认浏览器打开（与设置页「打开链接」同一条通道）。
 *
 * 覆盖三种写法：
 *   - 带协议：https://a.com/x、http://a.com
 *   - www 开头：www.a.com
 *   - 裸域名：a.com、a.com/x（只认常见顶级域，避免把 1.2.3 这种版本号当成域名）
 */

// URL 允许的 ASCII 安全字符：刻意排除空白、CJK 汉字、全角标点与半角引号/括号，
// 避免「www.lunath.top的请求…」这类中文紧跟域名时把整段中文吞进链接。
const URL_CHAR = "[a-zA-Z0-9\\-._~:/?#\\[\\]@!$&'*+,;=%]";

// 链接尾部需要剥离的中英文标点（含全角括号、顿号、省略号等）
const TRAILING_PUNCT = /[.,;:!?，。；：！？、）)】」》…·～]+$/;

const URL_PATTERN = new RegExp(
  `(?:https?://${URL_CHAR}+|www\\.${URL_CHAR}+|\\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:com|cn|net|org|io|dev|app|top|xyz|gg|me|co|info|site|link|tech|ai|cc|tv|club|shop)(?:/${URL_CHAR}*)?)`,
  "gi",
);

/** 剥掉链接尾部附着的中英文标点 */
function stripTrailing(raw: string): string {
  return raw.replace(TRAILING_PUNCT, "");
}

/** 裸域名补 https://，其余原样 */
function normalizeUrl(raw: string): string {
  const trimmed = stripTrailing(raw);
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return "https://" + trimmed;
}

/** 用系统默认浏览器打开；Tauri 通道不可用时退回 window.open */
export function openExternalUrl(url: string): void {
  const target = normalizeUrl(url);
  invoke("open_system_browser", { url: target }).catch(() => {
    try {
      window.open(target, "_blank", "noopener,noreferrer");
    } catch {
      // 两种通道都失败就什么都不做，至少不抛错打断渲染
    }
  });
}

export interface LinkToken {
  kind: "text" | "link";
  value: string;
}

/** 把纯文本切成「文本 / 链接」交替的 token 数组（纯函数，便于单测） */
export function splitLinkTokens(text: string): LinkToken[] {
  const tokens: LinkToken[] = [];
  let lastIndex = 0;
  // 每次匹配都要重新起算，避免全局正则的 lastIndex 污染
  const re = new RegExp(URL_PATTERN.source, URL_PATTERN.flags);
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    if (start > lastIndex) tokens.push({ kind: "text", value: text.slice(lastIndex, start) });

    const display = stripTrailing(raw);
    tokens.push({ kind: "link", value: display });
    const trailing = raw.slice(display.length);
    if (trailing) tokens.push({ kind: "text", value: trailing });
    lastIndex = start + raw.length;
  }

  if (lastIndex < text.length) tokens.push({ kind: "text", value: text.slice(lastIndex) });
  return tokens;
}

/**
 * 把纯文本切成「文本 / 链接」交替的节点数组。
 * 保留原始换行由外层 whiteSpace: pre-wrap 负责，这里只替换文本片段。
 */
export function linkifyText(text: string, linkColor?: string): ReactNode[] {
  if (!text) return [];
  const nodes: ReactNode[] = [];

  splitLinkTokens(text).forEach((token, index) => {
    if (token.kind === "text") {
      nodes.push(token.value);
      return;
    }
    const display = token.value;
    nodes.push(
      <a
        key={`link-${index}`}
        href={normalizeUrl(display)}
        title={normalizeUrl(display)}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          openExternalUrl(display);
        }}
        style={{
          color: linkColor || "inherit",
          textDecoration: "underline",
          textUnderlineOffset: "2px",
          cursor: "pointer",
          wordBreak: "break-all",
        }}
      >
        {display}
      </a>,
    );
  });

  return nodes.length > 0 ? nodes : [text];
}
