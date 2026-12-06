import { JSDOM } from "jsdom";

// YouTube pages are JS-driven shells whose transcripts live in timedtext
// caption tracks rather than article HTML. The browser extension captures
// metadata + captions directly from the user's session (avoiding cloud IP
// blocks) inside a <template id="readsooner-youtube-data"> block; for URL-only
// saves we fall back to fetching the watch page and timedtext track on the
// server. Either way, the result becomes clean semantic HTML with a thumbnail
// link and timestamped transcript paragraphs for extractArticle() to sanitize
// and store (preserving strict frame-src 'none' CSP, decision 163).

export const YOUTUBE_CAPTURE_ID = "readsooner-youtube-data";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);

export interface YoutubeCaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
  name?: string;
}

export interface YoutubeCaptionCue {
  startSec: number;
  text: string;
}

export interface YoutubeVideoMeta {
  videoId: string;
  title: string | null;
  channel: string | null;
  description: string | null;
  publishedAt: string | null;
  durationSeconds: number | null;
  language: string | null;
  thumbnailUrl: string;
}

export interface YoutubeVideoData extends YoutubeVideoMeta {
  captions: YoutubeCaptionCue[];
}

/** Extracts the 11-character YouTube video ID from a watch, shorts, live or youtu.be URL. */
export function youtubeVideoId(input: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host === "youtu.be" || host === "www.youtu.be") {
    const id = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    return VIDEO_ID.test(id) ? id : null;
  }
  if (!YOUTUBE_HOSTS.has(host)) return null;
  if (parsed.pathname === "/watch") {
    const id = parsed.searchParams.get("v") ?? "";
    return VIDEO_ID.test(id) ? id : null;
  }
  const match = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(parsed.pathname);
  return match ? match[1]! : null;
}

export function canonicalYoutubeUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

export function youtubeOembedUrl(videoId: string): string {
  return `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalYoutubeUrl(videoId))}&format=json`;
}

function cleanString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeCues(raw: unknown): YoutubeCaptionCue[] {
  if (!Array.isArray(raw)) return [];
  const cues: YoutubeCaptionCue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const startSec = typeof rec.startSec === "number" && Number.isFinite(rec.startSec) && rec.startSec >= 0 ? Math.floor(rec.startSec) : null;
    const text = typeof rec.text === "string" ? rec.text.replace(/\s+/g, " ").trim() : "";
    if (startSec !== null && text) cues.push({ startSec, text });
  }
  return cues;
}

/** Reads the extension's embedded YouTube capture payload from submitted HTML, if present and matching `videoId`. */
export function parseExtensionYoutubeCapture(html: string, videoId: string): YoutubeVideoData | null {
  const pattern = new RegExp(`<template\\b[^>]*\\bid=["']${YOUTUBE_CAPTURE_ID}["'][^>]*>([\\s\\S]*?)<\\/template>`, "i");
  const match = pattern.exec(html);
  if (!match?.[1]) return null;
  let parsed: unknown;
  try {
    // Text nodes serialized inside <template> escape &, < and > as HTML entities.
    const raw = match[1]
      .trim()
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  if (rec.videoId !== videoId) return null;
  const duration = typeof rec.durationSeconds === "number" && Number.isFinite(rec.durationSeconds) ? Math.max(0, Math.round(rec.durationSeconds)) : null;
  return {
    videoId,
    title: cleanString(rec.title),
    channel: cleanString(rec.channel),
    description: cleanString(rec.description),
    publishedAt: cleanString(rec.publishedAt),
    durationSeconds: duration,
    language: cleanString(rec.language),
    thumbnailUrl: cleanString(rec.thumbnailUrl) ?? youtubeThumbnailUrl(videoId),
    captions: normalizeCues(rec.captions),
  };
}

/** Finds a balanced JSON object starting at `startIndex` (which must point to `{`). */
function sliceJsonObject(source: string, startIndex: number): string | null {
  if (source[startIndex] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return source.slice(startIndex, i + 1);
    }
  }
  return null;
}

/** Extracts `ytInitialPlayerResponse` JSON from YouTube watch page HTML. */
export function extractPlayerResponse(html: string): Record<string, unknown> | null {
  const markers = ["var ytInitialPlayerResponse = ", "ytInitialPlayerResponse = ", '"ytInitialPlayerResponse":'];
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;
    const brace = html.indexOf("{", idx + marker.length);
    if (brace === -1) continue;
    const json = sliceJsonObject(html, brace);
    if (!json) continue;
    try {
      const parsed = JSON.parse(json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next marker.
    }
  }
  return null;
}

/** Parses video metadata and available caption tracks from a YouTube player response object (watch HTML or InnerTube). */
export function parseYoutubePlayerResponse(
  player: Record<string, unknown>,
  videoId: string,
): { meta: YoutubeVideoMeta; captionTracks: YoutubeCaptionTrack[] } | null {
  const details = (player.videoDetails ?? {}) as Record<string, unknown>;
  if (typeof details.videoId === "string" && details.videoId !== videoId) return null;

  const microformat = ((player.microformat as Record<string, unknown> | undefined)?.playerMicroformatRenderer ?? {}) as Record<string, unknown>;
  const rawTracks = (
    (player.captions as Record<string, unknown> | undefined)?.playerCaptionsTracklistRenderer as Record<string, unknown> | undefined
  )?.captionTracks;

  const captionTracks: YoutubeCaptionTrack[] = [];
  if (Array.isArray(rawTracks)) {
    for (const track of rawTracks) {
      if (!track || typeof track !== "object") continue;
      const t = track as Record<string, unknown>;
      const baseUrl = cleanString(t.baseUrl);
      const languageCode = cleanString(t.languageCode);
      if (!baseUrl || !languageCode) continue;
      const nameObj = t.name as { simpleText?: unknown } | undefined;
      captionTracks.push({
        baseUrl,
        languageCode,
        kind: cleanString(t.kind) ?? undefined,
        name: cleanString(nameObj?.simpleText) ?? undefined,
      });
    }
  }

  const lengthRaw = typeof details.lengthSeconds === "string" ? Number.parseInt(details.lengthSeconds, 10) : typeof details.lengthSeconds === "number" ? details.lengthSeconds : Number.NaN;
  const meta: YoutubeVideoMeta = {
    videoId,
    title: cleanString(details.title),
    channel: cleanString(details.author) ?? cleanString(microformat.ownerChannelName),
    description: cleanString(details.shortDescription),
    publishedAt: cleanString(microformat.publishDate) ?? cleanString(microformat.uploadDate),
    durationSeconds: Number.isFinite(lengthRaw) && lengthRaw >= 0 ? lengthRaw : null,
    language: captionTracks[0]?.languageCode ?? null,
    thumbnailUrl: youtubeThumbnailUrl(videoId),
  };
  // Blocked responses (e.g. LOGIN_REQUIRED on datacenter IPs) omit videoDetails and captions.
  if (!meta.title && !meta.channel && !meta.description && captionTracks.length === 0) return null;
  return { meta, captionTracks };
}

/** Parses public video metadata from YouTube's oEmbed JSON endpoint. */
export function parseYoutubeOembed(data: unknown, videoId: string): YoutubeVideoMeta | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const rec = data as Record<string, unknown>;
  const title = cleanString(rec.title);
  const channel = cleanString(rec.author_name);
  if (!title && !channel) return null;
  return {
    videoId,
    title,
    channel,
    description: null,
    publishedAt: null,
    durationSeconds: null,
    language: null,
    thumbnailUrl: cleanString(rec.thumbnail_url) ?? youtubeThumbnailUrl(videoId),
  };
}

/** Merges video metadata, keeping non-null fields from `primary` and filling gaps from `fallback`. */
export function mergeYoutubeMeta(primary: YoutubeVideoMeta | null, fallback: YoutubeVideoMeta | null): YoutubeVideoMeta | null {
  if (!primary) return fallback;
  if (!fallback) return primary;
  return {
    videoId: primary.videoId,
    title: primary.title ?? fallback.title,
    channel: primary.channel ?? fallback.channel,
    description: primary.description ?? fallback.description,
    publishedAt: primary.publishedAt ?? fallback.publishedAt,
    durationSeconds: primary.durationSeconds ?? fallback.durationSeconds,
    language: primary.language ?? fallback.language,
    thumbnailUrl: primary.thumbnailUrl || fallback.thumbnailUrl,
  };
}

/** Parses structured transcript JSON returned by Gemini's YouTube fallback. */
export function parseGeminiYoutubeTranscript(data: unknown): { language: string | null; captions: YoutubeCaptionCue[] } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { language: null, captions: [] };
  const rec = data as Record<string, unknown>;
  return {
    language: cleanString(rec.language),
    captions: normalizeCues(rec.segments),
  };
}

/** Parses video metadata and available caption tracks from a YouTube watch page's HTML. */
export function parseYoutubeWatchHtml(
  html: string,
  videoId: string,
): { meta: YoutubeVideoMeta; captionTracks: YoutubeCaptionTrack[] } | null {
  const player = extractPlayerResponse(html);
  if (!player) return null;
  return parseYoutubePlayerResponse(player, videoId);
}

/** Picks the best caption track: manual in the video's spoken language, then any manual track, then ASR/first track. */
export function pickCaptionTrack(tracks: YoutubeCaptionTrack[]): YoutubeCaptionTrack | null {
  if (tracks.length === 0) return null;
  const manual = tracks.filter((track) => track.kind !== "asr");
  const asrLang = tracks.find((track) => track.kind === "asr")?.languageCode;
  if (asrLang) {
    const matchingManual = manual.find((track) => track.languageCode === asrLang);
    if (matchingManual) return matchingManual;
  }
  if (manual.length > 0) return manual[0]!;
  return tracks[0]!;
}

/** Parses YouTube's `fmt=json3` timedtext response into timestamped cues. */
export function parseYoutubeCaptionsJson3(data: unknown): YoutubeCaptionCue[] {
  if (!data || typeof data !== "object") return [];
  const events = (data as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];
  const cues: YoutubeCaptionCue[] = [];
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const rec = event as { tStartMs?: unknown; segs?: unknown };
    if (typeof rec.tStartMs !== "number" || !Array.isArray(rec.segs)) continue;
    const text = rec.segs
      .map((seg) => (seg && typeof seg === "object" && typeof (seg as { utf8?: unknown }).utf8 === "string" ? (seg as { utf8: string }).utf8 : ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (text) cues.push({ startSec: Math.max(0, Math.floor(rec.tStartMs / 1000)), text });
  }
  return cues;
}

/** Parses YouTube's classic XML `<transcript><text start="..">...</text></transcript>` format. */
export function parseYoutubeCaptionsXml(xml: string): YoutubeCaptionCue[] {
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  const nodes = dom.window.document.querySelectorAll("text, p");
  const cues: YoutubeCaptionCue[] = [];
  for (const node of nodes) {
    const rawStart = node.getAttribute("start") ?? node.getAttribute("t");
    if (!rawStart) continue;
    const parsed = Number.parseFloat(rawStart);
    if (!Number.isFinite(parsed) || parsed < 0) continue;
    // `t` on srv3 is in ms, `start` on srv1 is in seconds.
    const startSec = node.hasAttribute("t") && !node.hasAttribute("start") ? Math.floor(parsed / 1000) : Math.floor(parsed);
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text) cues.push({ startSec, text });
  }
  return cues;
}

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Groups individual caption cues into readable ~45-second / ~400-character paragraphs. */
export function groupTranscriptParagraphs(cues: YoutubeCaptionCue[]): YoutubeCaptionCue[] {
  const paragraphs: YoutubeCaptionCue[] = [];
  let startSec: number | null = null;
  let buffer = "";

  const flush = () => {
    const trimmed = buffer.trim();
    if (startSec !== null && trimmed) {
      paragraphs.push({ startSec, text: trimmed });
    }
    startSec = null;
    buffer = "";
  };

  for (const cue of cues) {
    if (startSec === null) {
      startSec = cue.startSec;
      buffer = cue.text;
      continue;
    }
    const elapsed = cue.startSec - startSec;
    const endsSentence = /[.!?。！？]$/.test(buffer);
    if ((elapsed >= 45 && endsSentence) || elapsed >= 65 || buffer.length + cue.text.length > 480) {
      flush();
      startSec = cue.startSec;
      buffer = cue.text;
    } else {
      buffer = `${buffer} ${cue.text}`;
    }
  }
  flush();
  return paragraphs;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Turns YouTube metadata and transcript cues into clean semantic HTML that
 * extractArticle() reads and sanitizes like any web page (no iframe, so CSP
 * frame-src 'none' stays intact).
 */
export function youtubeVideoPage(data: YoutubeVideoData): string {
  const watchUrl = canonicalYoutubeUrl(data.videoId);
  const title = data.title ?? `YouTube video (${data.videoId})`;
  const paragraphs = groupTranscriptParagraphs(data.captions);
  const durationLine = data.durationSeconds ? `Duration: ${formatTimestamp(data.durationSeconds)}` : null;

  const metaTags = [
    `<title>${escapeHtml(title)}</title>`,
    `<link rel="canonical" href="${escapeHtml(watchUrl)}">`,
    `<meta property="og:site_name" content="YouTube">`,
    data.channel ? `<meta name="author" content="${escapeHtml(data.channel)}">` : "",
    data.publishedAt ? `<meta property="article:published_time" content="${escapeHtml(data.publishedAt)}">` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const figure = `<figure><a href="${escapeHtml(watchUrl)}"><img src="${escapeHtml(data.thumbnailUrl)}" alt="${escapeHtml(title)}"></a>${
    durationLine ? `<figcaption>${escapeHtml(durationLine)}</figcaption>` : ""
  }</figure>`;

  const descriptionBlocks = data.description
    ? data.description
        .split(/\n{2,}/)
        .map((part) => part.trim())
        .filter(Boolean)
        .slice(0, 6)
        .map((part) => `<p>${escapeHtml(part).replace(/\n/g, "<br>")}</p>`)
        .join("\n")
    : "";

  const transcriptHtml =
    paragraphs.length > 0
      ? `<h2>Transcript</h2>\n${paragraphs
          .map(
            (para) =>
              `<p><a href="https://youtu.be/${encodeURIComponent(data.videoId)}?t=${para.startSec}">[${formatTimestamp(para.startSec)}]</a> ${escapeHtml(para.text)}</p>`,
          )
          .join("\n")}`
      : "";

  const body = [
    `<article>`,
    `<h1>${escapeHtml(title)}</h1>`,
    figure,
    transcriptHtml,
    descriptionBlocks ? `<h2>Description</h2>\n${descriptionBlocks}` : "",
    `</article>`,
  ]
    .filter(Boolean)
    .join("\n");

  const langAttr = data.language ? ` lang="${escapeHtml(data.language)}"` : "";
  return `<!DOCTYPE html><html${langAttr}><head><meta charset="utf-8">${metaTags}</head><body>${body}</body></html>`;
}
