import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  beginReadFetch,
  clearPendingReadRemovals,
  getReadCache,
  invalidateReadCache,
  isReadStale,
  markReadCacheStale,
  peekPendingReadRemovals,
  pruneArticlesFromReadCache,
  queuePendingReadRemoval,
  setReadCache,
  shouldCollapseInView,
  type ReadPageData,
} from "./swr-cache";

function samplePage(ids: string[]): ReadPageData {
  return {
    items: ids.map((id) => ({
      id,
      url: `https://example.com/${id}`,
      title: `Article ${id}`,
      siteName: "Example",
      status: "ready",
      error: null,
      errorMessage: null,
      favorite: false,
      archivedAt: null,
      readAt: null,
      savedAt: "2026-12-25T00:00:00.000Z",
      readingMinutes: 3,
      previewOnly: false,
      folderName: null,
      tldr: null,
      summaryStatus: "ready",
      summaryError: null,
      summaryErrorMessage: null,
    })),
    hasMore: false,
    folders: [],
    tags: [],
  };
}

describe("swr-cache read helpers", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    (globalThis as { window?: unknown }).window = {};
    invalidateReadCache();
  });

  afterEach(() => {
    invalidateReadCache();
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  it("marks cached read views stale without dropping cached snapshots", () => {
    setReadCache("/read", samplePage(["a", "b"]), Date.now());
    expect(isReadStale("/read")).toBe(false);

    markReadCacheStale();

    expect(isReadStale("/read")).toBe(true);
    expect(getReadCache("/read")?.data.items.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("rejects out-of-order cache writes for the same key and writes superseded by invalidation", () => {
    const key = "/read?view=favorites";
    const v1 = beginReadFetch(key);
    const v2 = beginReadFetch(key);

    expect(setReadCache(key, samplePage(["newer"]), Date.now(), v2)).toBe(true);
    expect(setReadCache(key, samplePage(["older"]), Date.now(), v1)).toBe(false);
    expect(getReadCache(key)?.data.items.map((item) => item.id)).toEqual(["newer"]);

    // Invalidation also advances the minimum accepted version for in-flight fetches.
    const v3 = beginReadFetch(key);
    markReadCacheStale();
    expect(setReadCache(key, samplePage(["pre-invalidation"]), Date.now(), v3)).toBe(false);
    expect(isReadStale(key)).toBe(true);
    expect(getReadCache(key)?.data.items.map((item) => item.id)).toEqual(["newer"]);

    const v4 = beginReadFetch(key);
    expect(setReadCache(key, samplePage(["post-invalidation"]), Date.now(), v4)).toBe(true);
    expect(isReadStale(key)).toBe(false);
    expect(getReadCache(key)?.data.items.map((item) => item.id)).toEqual(["post-invalidation"]);
  });

  it("queues archive and delete removals, marks cache stale, and filters by view", () => {
    const now = 1_000_000;
    setReadCache("/read", samplePage(["a", "b"]), now);
    setReadCache("/read?view=favorites", samplePage(["a", "b"]), now);

    queuePendingReadRemoval("a", "archive", now);
    queuePendingReadRemoval("b", "delete", now);

    expect(isReadStale("/read")).toBe(true);
    expect(isReadStale("/read?view=favorites")).toBe(true);
    expect(shouldCollapseInView("archive", "inbox")).toBe(true);
    expect(shouldCollapseInView("archive", "favorites")).toBe(false);
    expect(shouldCollapseInView("archive", "archive")).toBe(false);
    expect(shouldCollapseInView("delete", "favorites")).toBe(true);
    expect(shouldCollapseInView("delete", "archive")).toBe(true);

    expect(peekPendingReadRemovals("inbox", now + 500)).toEqual(["a", "b"]);
    expect(peekPendingReadRemovals("favorites", now + 500)).toEqual(["b"]);
    expect(peekPendingReadRemovals("archive", now + 500)).toEqual(["b"]);

    // Peeking is idempotent (StrictMode-safe) until cleared or expired.
    expect(peekPendingReadRemovals("inbox", now + 600)).toEqual(["a", "b"]);

    clearPendingReadRemovals(["a"]);
    expect(peekPendingReadRemovals("inbox", now + 600)).toEqual(["b"]);

    // Entries expire after the pending window so stale IDs never linger.
    expect(peekPendingReadRemovals("inbox", now + 20_000)).toEqual([]);
  });

  it("prunes finished collapsed articles from a cached read view", () => {
    setReadCache("/read", samplePage(["a", "b", "c"]), Date.now());

    pruneArticlesFromReadCache("/read", new Set(["b"]));

    expect(getReadCache("/read")?.data.items.map((item) => item.id)).toEqual(["a", "c"]);
  });
});
