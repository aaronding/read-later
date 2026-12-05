// An article kept on the device for reading offline (decision 153): what the
// server sends for it, and what the browser keeps in IndexedDB. Shared by the
// server and the browser, so it holds only types and plain functions.

/** The summary shown with a kept article: its text, without costs. */
export interface KeptSummary {
  model: string;
  language: string | null;
  tldr: string | null;
  keyPoints: string[] | null;
  partial: boolean;
}

/** A kept article's clean copy and summary, as the server sends it. */
export interface OfflineCopy {
  id: string;
  /** Changes whenever the article or its shown summary does, so a kept copy can be checked cheaply. */
  version: string;
  url: string;
  title: string | null;
  siteName: string | null;
  author: string | null;
  lang: string | null;
  /** ISO dates. */
  publishedAt: string | null;
  savedAt: string;
  readingMinutes: number | null;
  previewOnly: boolean;
  favorite?: boolean;
  archived?: boolean;
  /** Sanitized with DOMPurify before it was stored on the server. */
  contentHtml: string | null;
  excerpt: string | null;
  summary: KeptSummary | null;
}

/** A copy as the browser keeps it, with when it was kept. */
export interface KeptArticle extends OfflineCopy {
  keptAt: string;
  /** True when pulled automatically by the unread-Inbox setting rather than pinned by hand. */
  autoKept?: boolean;
}

export const OFFLINE_ACTION_KINDS = ["archive", "unarchive", "favorite", "unfavorite", "delete"] as const;
export type OfflineActionKind = (typeof OFFLINE_ACTION_KINDS)[number];

/** An action taken while offline, waiting to be replayed on the server once online. */
export interface OfflineAction {
  id: string;
  articleId: string;
  action: OfflineActionKind;
  queuedAt: string;
}

export const AUTO_KEEP_OPTIONS = [0, 10, 25, 50] as const;
export type AutoKeepLimit = (typeof AUTO_KEEP_OPTIONS)[number];

export function isAutoKeepLimit(value: unknown): value is AutoKeepLimit {
  return typeof value === "number" && (AUTO_KEEP_OPTIONS as readonly number[]).includes(value);
}

/** What the browser asks the server for: the kept articles' ids, each with the version it has (null for none yet). */
export type HaveVersions = Record<string, string | null>;

export interface OfflineSyncRequest {
  have: HaveVersions;
  actions: OfflineAction[];
  autoKeepLimit: AutoKeepLimit;
}

/** The server's answer: copies that are new or changed, ids it no longer has, and applied action ids. */
export interface OfflineSync {
  copies: OfflineCopy[];
  removed: string[];
  appliedActions?: string[];
  /** When autoKeepLimit > 0, the ids of the newest unread Inbox articles to keep automatically. */
  autoKeepIds?: string[];
}

/** The most articles one request may ask about. */
export const MAX_SYNC_IDS = 1000;
/** The most queued actions one request may replay. */
export const MAX_OFFLINE_ACTIONS = 200;

const UUID = /^[0-9a-f-]{36}$/i;

/** The version of an article's copy, from when it and its shown summary last changed. */
export function copyVersion(articleUpdatedAt: Date, summary: { id: string; updatedAt: Date } | undefined): string {
  return `${articleUpdatedAt.getTime()}:${summary ? `${summary.id}:${summary.updatedAt.getTime()}` : ""}`;
}

/** Reads a request body that should be HaveVersions, or null when it isn't one. */
export function parseHaveVersions(body: unknown): HaveVersions | null {
  if (!body || typeof body !== "object" || !("have" in body)) return null;
  const have = body.have;
  if (!have || typeof have !== "object" || Array.isArray(have)) return null;
  const entries = Object.entries(have);
  if (entries.length > MAX_SYNC_IDS) return null;
  for (const [id, version] of entries) {
    if (!UUID.test(id)) return null;
    if (version !== null && typeof version !== "string") return null;
  }
  return have as HaveVersions;
}

/** Reads a POST /api/offline body with have versions, optional queued actions and optional auto-keep limit. */
export function parseOfflineRequest(body: unknown): OfflineSyncRequest | null {
  const have = parseHaveVersions(body);
  if (!have || !body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;

  const actions: OfflineAction[] = [];
  if (record.actions !== undefined) {
    if (!Array.isArray(record.actions) || record.actions.length > MAX_OFFLINE_ACTIONS) return null;
    for (const item of record.actions) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const entry = item as Record<string, unknown>;
      if (typeof entry.id !== "string" || !entry.id || entry.id.length > 100) return null;
      if (typeof entry.articleId !== "string" || !UUID.test(entry.articleId)) return null;
      if (typeof entry.action !== "string" || !(OFFLINE_ACTION_KINDS as readonly string[]).includes(entry.action)) return null;
      if (typeof entry.queuedAt !== "string") return null;
      actions.push({
        id: entry.id,
        articleId: entry.articleId,
        action: entry.action as OfflineActionKind,
        queuedAt: entry.queuedAt,
      });
    }
  }

  let autoKeepLimit: AutoKeepLimit = 0;
  if (record.autoKeepLimit !== undefined) {
    if (!isAutoKeepLimit(record.autoKeepLimit)) return null;
    autoKeepLimit = record.autoKeepLimit;
  }

  return { have, actions, autoKeepLimit };
}
