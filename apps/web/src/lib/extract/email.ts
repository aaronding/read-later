import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import { sanitizeArticleHtml } from "./sanitize";
import { cleanText, textStats } from "./text-stats";

export interface EmailInput {
  from: string;
  fromName?: string | null;
  subject?: string | null;
  html?: string | null;
  text?: string | null;
  date?: string | null;
}

export interface ExtractedEmail {
  title: string;
  author: string | null;
  siteName: string | null;
  publishedAt: Date | null;
  lang: string | null;
  excerpt: string | null;
  contentHtml: string;
  textContent: string;
  wordCount: number;
  readingMinutes: number;
  webUrl: string | null;
}

const VIEW_ONLINE_TEXT = /\b(view\s+(this\s+)?(email\s+)?(in\s+(your\s+)?browser|online|on\s+the\s+web)|read\s+(this\s+)?(online|in\s+(your\s+)?browser)|read\s+in\s+app)\b/i;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function senderDomain(from: string): string | null {
  const email = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const at = email.lastIndexOf("@");
  if (at === -1) return null;
  const host = email.slice(at + 1).trim().toLowerCase();
  return host || null;
}

export function cleanEmailAddress(from: string): string | null {
  const candidate = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : null;
}

function stripTrackingAndHidden(document: Document): void {
  document.querySelectorAll("script, style, noscript, iframe, object, embed").forEach((el) => el.remove());
  // Hidden preheaders commonly used by newsletter platforms.
  for (const el of document.querySelectorAll("[style]")) {
    const style = (el.getAttribute("style") ?? "").toLowerCase();
    if (/display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\s*;|$)|max-height\s*:\s*0(?:px)?(?:\s*;|$)/.test(style)) {
      el.remove();
    }
  }
  // 1x1 / 0x0 tracking pixels.
  for (const img of document.querySelectorAll("img")) {
    const w = img.getAttribute("width")?.trim();
    const h = img.getAttribute("height")?.trim();
    if (w === "0" || w === "1" || h === "0" || h === "1") {
      img.remove();
    }
  }
}

function findWebViewUrl(document: Document): string | null {
  for (const link of document.querySelectorAll("a[href]")) {
    const text = (link.textContent ?? "").trim();
    if (!VIEW_ONLINE_TEXT.test(text)) continue;
    const href = link.getAttribute("href")?.trim();
    if (!href) continue;
    try {
      const url = new URL(href);
      if (url.protocol === "https:" || url.protocol === "http:") return url.href;
    } catch {
      // ignore invalid href
    }
  }
  return null;
}

function plainTextToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

function htmlToPlainText(html: string): string {
  const dom = new JSDOM(`<body>${html}</body>`);
  const body = dom.window.document.body;
  const blocks = new Set(["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "TR", "HR"]);
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      parts.push(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).tagName.toUpperCase();
    if (tag === "BR") {
      parts.push("\n");
      return;
    }
    if (blocks.has(tag)) parts.push("\n");
    for (const child of node.childNodes) walk(child);
    if (blocks.has(tag)) parts.push("\n");
    if (tag === "TD" || tag === "TH") parts.push(" ");
  };
  walk(body);
  return cleanText(parts.join(""));
}

/**
 * Extracts a clean, sanitized article from an inbound newsletter email.
 * Tries Mozilla Readability first, falling back to DOMPurify-cleaned email
 * HTML when nested layout tables cause Readability to drop content.
 */
export function extractEmailArticle(input: EmailInput): ExtractedEmail {
  const title = input.subject?.trim() || "Untitled newsletter";
  const fromName = input.fromName?.trim() || null;
  const author = fromName ?? cleanEmailAddress(input.from) ?? (input.from.trim() || null);
  const siteName = fromName ?? senderDomain(input.from);
  const publishedAt = parseDate(input.date);

  let webUrl: string | null = null;
  let lang: string | null = null;
  let contentHtml = "";
  let excerpt: string | null = null;

  if (input.html && input.html.trim()) {
    const dom = new JSDOM(input.html, { url: "https://readsooner.local/" });
    const doc = dom.window.document;
    lang = doc.documentElement.getAttribute("lang")?.trim() || null;
    webUrl = findWebViewUrl(doc);
    stripTrackingAndHidden(doc);

    const rawBodyHtml = doc.body?.innerHTML ?? "";
    const fallbackSanitized = sanitizeArticleHtml(rawBodyHtml);
    const fallbackText = htmlToPlainText(fallbackSanitized);

    const readerDoc = new JSDOM(`<!DOCTYPE html><html><body>${rawBodyHtml}</body></html>`, {
      url: webUrl ?? "https://readsooner.local/",
    }).window.document;
    const parsed = new Readability(readerDoc).parse();
    const readableSanitized = parsed?.content ? sanitizeArticleHtml(parsed.content) : "";
    const readableText = readableSanitized ? htmlToPlainText(readableSanitized) : "";

    // Keep Readability when it retained at least half the newsletter's text;
    // otherwise fall back to sanitized email HTML (common for table layouts).
    if (readableText && (fallbackText.length === 0 || readableText.length >= fallbackText.length * 0.5)) {
      contentHtml = readableSanitized;
      excerpt = parsed?.excerpt?.trim() || null;
    } else {
      contentHtml = fallbackSanitized;
    }
  }

  if (!contentHtml.trim() && input.text?.trim()) {
    contentHtml = sanitizeArticleHtml(plainTextToHtml(input.text));
  }

  const textContent = contentHtml ? htmlToPlainText(contentHtml) : cleanText(input.text ?? "");
  const stats = textStats(textContent);
  if (!excerpt && textContent) {
    excerpt = textContent.slice(0, 280).trim();
  }

  return {
    title: title.slice(0, 500),
    author,
    siteName,
    publishedAt,
    lang,
    excerpt,
    contentHtml,
    textContent,
    wordCount: stats.wordCount,
    readingMinutes: stats.readingMinutes,
    webUrl,
  };
}
