import type { SerializedArticleItem } from "@/app/api/read/route";
import type { LibraryView } from "./library";
import type { SerializedWordEntry } from "./wordbook";
import type { WordbookPrefs } from "./wordbook-prefs";

/** How long cached Read / Words data stays fresh before background revalidation (ms). */
export const CACHE_TTL_MS = 60_000;

export type ReadRemovalKind = "archive" | "delete";

export interface ReadFolderItem {
  id: string;
  name: string;
  count: number;
}

export interface ReadTagItem {
  id: string;
  name: string;
  count: number;
}

export interface ReadPageData {
  items: SerializedArticleItem[];
  hasMore: boolean;
  folders: ReadFolderItem[];
  tags: ReadTagItem[];
}

export interface WordsPageData {
  words: SerializedWordEntry[];
  prefs: WordbookPrefs;
}

interface Timestamped<T> {
  data: T;
  fetchedAt: number;
}

const PENDING_REMOVAL_TTL_MS = 10_000;

interface PendingRemoval {
  kind: ReadRemovalKind;
  queuedAt: number;
}

const readCache = new Map<string, Timestamped<ReadPageData>>();
const readKeyVersions = new Map<string, number>();
let readCacheVersionSeq = 0;
let globalMinReadVersion = 0;
const pendingReadRemovals = new Map<string, PendingRemoval>();
let wordsCache: Timestamped<WordsPageData> | null = null;

/** Starts a versioned fetch for `key` so older or pre-invalidation responses cannot overwrite the cache. */
export function beginReadFetch(key: string): number {
  const version = ++readCacheVersionSeq;
  if (typeof window !== "undefined") {
    readKeyVersions.set(key, version);
  }
  return version;
}

export function getReadCache(key: string): Timestamped<ReadPageData> | null {
  if (typeof window === "undefined") return null;
  return readCache.get(key) ?? null;
}

export function setReadCache(
  key: string,
  data: ReadPageData,
  fetchedAt = Date.now(),
  version?: number,
): boolean {
  if (typeof window === "undefined") return false;
  if (version !== undefined) {
    const latestForKey = readKeyVersions.get(key) ?? 0;
    if (version < globalMinReadVersion || version < latestForKey) {
      return false;
    }
  }
  readCache.set(key, { data, fetchedAt });
  return true;
}

export function isReadStale(key: string): boolean {
  if (typeof window === "undefined") return true;
  const entry = readCache.get(key);
  if (!entry) return true;
  return Date.now() - entry.fetchedAt >= CACHE_TTL_MS;
}

export function invalidateReadCache(): void {
  if (typeof window === "undefined") return;
  globalMinReadVersion = ++readCacheVersionSeq;
  readKeyVersions.clear();
  readCache.clear();
  pendingReadRemovals.clear();
}

/**
 * Marks all cached Read views stale so they revalidate immediately on next
 * display without dropping the cached snapshot (avoiding a "Loading..." flash).
 */
export function markReadCacheStale(): void {
  if (typeof window === "undefined") return;
  globalMinReadVersion = ++readCacheVersionSeq;
  for (const [key, entry] of readCache) {
    readCache.set(key, { data: entry.data, fetchedAt: 0 });
  }
}

/** Optimistically removes finished collapsed articles from one cached Read view. */
export function pruneArticlesFromReadCache(key: string, ids: ReadonlySet<string>): void {
  if (typeof window === "undefined" || ids.size === 0) return;
  const entry = readCache.get(key);
  if (!entry) return;
  const filtered = entry.data.items.filter((item) => !ids.has(item.id));
  if (filtered.length === entry.data.items.length) return;
  readCache.set(key, {
    data: { ...entry.data, items: filtered },
    fetchedAt: entry.fetchedAt,
  });
}

/** Whether archiving or deleting an article removes it from the given Read list view. */
export function shouldCollapseInView(kind: ReadRemovalKind, view: LibraryView): boolean {
  return kind === "delete" || view === "inbox";
}

/**
 * Records an article archived or deleted from the reader so the Read list can
 * collapse its card on return while revalidating fresh data in the background.
 */
export function queuePendingReadRemoval(articleId: string, kind: ReadRemovalKind, now = Date.now()): void {
  if (typeof window === "undefined" || !articleId) return;
  const existing = pendingReadRemovals.get(articleId);
  const nextKind: ReadRemovalKind = existing?.kind === "delete" || kind === "delete" ? "delete" : kind;
  pendingReadRemovals.set(articleId, { kind: nextKind, queuedAt: now });
  markReadCacheStale();
}

/** Lists unexpired queued reader removals that should visually collapse in `view`. */
export function peekPendingReadRemovals(view: LibraryView, now = Date.now()): string[] {
  if (typeof window === "undefined" || pendingReadRemovals.size === 0) return [];
  const matching: string[] = [];
  for (const [id, entry] of pendingReadRemovals) {
    if (now - entry.queuedAt > PENDING_REMOVAL_TTL_MS) {
      pendingReadRemovals.delete(id);
      continue;
    }
    if (shouldCollapseInView(entry.kind, view)) {
      matching.push(id);
    }
  }
  return matching;
}

/** Clears completed (or no-longer-present) queued reader removals. */
export function clearPendingReadRemovals(ids?: Iterable<string>): void {
  if (typeof window === "undefined") return;
  if (!ids) {
    pendingReadRemovals.clear();
    return;
  }
  for (const id of ids) {
    pendingReadRemovals.delete(id);
  }
}

export function getWordsCache(): Timestamped<WordsPageData> | null {
  if (typeof window === "undefined") return null;
  return wordsCache;
}

export function setWordsCache(data: WordsPageData, fetchedAt = Date.now()): void {
  if (typeof window === "undefined") return;
  wordsCache = { data, fetchedAt };
}

export function isWordsStale(): boolean {
  if (typeof window === "undefined") return true;
  if (!wordsCache) return true;
  return Date.now() - wordsCache.fetchedAt >= CACHE_TTL_MS;
}

export function saveWordsSnapshot(words: SerializedWordEntry[]): void {
  if (typeof window === "undefined") return;
  if (wordsCache) {
    wordsCache = {
      data: { ...wordsCache.data, words },
      fetchedAt: wordsCache.fetchedAt,
    };
  }
}
