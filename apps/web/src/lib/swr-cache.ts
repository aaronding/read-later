import type { SerializedArticleItem } from "@/app/api/read/route";
import type { SerializedWordEntry } from "./wordbook";
import type { WordbookPrefs } from "./wordbook-prefs";

/** How long cached Read / Words data stays fresh before background revalidation (ms). */
export const CACHE_TTL_MS = 60_000;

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

const readCache = new Map<string, Timestamped<ReadPageData>>();
let wordsCache: Timestamped<WordsPageData> | null = null;

export function getReadCache(key: string): Timestamped<ReadPageData> | null {
  if (typeof window === "undefined") return null;
  return readCache.get(key) ?? null;
}

export function setReadCache(key: string, data: ReadPageData, fetchedAt = Date.now()): void {
  if (typeof window === "undefined") return;
  readCache.set(key, { data, fetchedAt });
}

export function isReadStale(key: string): boolean {
  if (typeof window === "undefined") return true;
  const entry = readCache.get(key);
  if (!entry) return true;
  return Date.now() - entry.fetchedAt >= CACHE_TTL_MS;
}

export function invalidateReadCache(): void {
  if (typeof window === "undefined") return;
  readCache.clear();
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
