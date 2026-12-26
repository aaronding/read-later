"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LibrarySortDir, LibrarySortField, LibraryView } from "@/lib/library";
import { parseReadView, readHref } from "@/lib/reader-origin";
import {
  beginReadFetch,
  clearPendingReadRemovals,
  getReadCache,
  isReadStale,
  markReadCacheStale,
  peekPendingReadRemovals,
  pruneArticlesFromReadCache,
  setReadCache,
  type ReadPageData,
} from "@/lib/swr-cache";
import { AddUrlForm } from "./add-url-form";
import { ArticleCard } from "./article-card";
import { isBusy } from "./article-status";
import { ListHistory } from "./reader-navigation";
import { RefreshButton } from "./refresh-button";
import { SortMenu } from "./sort-menu";

const COLLAPSE_DURATION_MS = 300;
const RETURN_COLLAPSE_DELAY_MS = 80;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

const SORT_OPTIONS = [
  { value: "date", label: "Date" },
  { value: "title", label: "Title" },
] as const;

function parseSort(sort: string | null, dir: string | null): { sort: LibrarySortField; dir: LibrarySortDir } {
  if (sort === "oldest") return { sort: "date", dir: "asc" };
  const field: LibrarySortField = sort === "title" ? "title" : "date";
  const direction: LibrarySortDir =
    dir === "asc" || dir === "desc" ? dir : field === "title" ? "asc" : "desc";
  return { sort: field, dir: direction };
}

export function ReadClientView({
  initialKey,
  initialData,
}: {
  initialKey?: string;
  initialData?: ReadPageData;
}) {
  const searchParams = useSearchParams();
  const t = useTranslations("Library");
  const tCommon = useTranslations("Common");
  const format = useFormatter();

  const view: LibraryView = parseReadView(searchParams.get("view"));
  const query = (searchParams.get("q") ?? "").slice(0, 200);
  const page = Math.max(0, Number.parseInt(searchParams.get("page") ?? "0", 10) || 0);
  const folderId = searchParams.get("folder") || undefined;
  const tag = searchParams.get("tag")?.slice(0, 60) || undefined;
  const { sort, dir } = parseSort(searchParams.get("sort"), searchParams.get("dir"));
  const savedNotice = searchParams.get("saved");
  const sharedNotice = searchParams.get("shared");

  const keep: Record<string, string> = {
    ...(query ? { q: query } : {}),
    ...(folderId ? { folder: folderId } : {}),
    ...(tag ? { tag } : {}),
    ...(sort !== "date" || dir !== "desc" ? { sort, dir } : {}),
  };

  const cacheKey = readHref(view, { ...keep, ...(page > 0 ? { page } : {}) });

  const [data, setData] = useState<ReadPageData | null>(() => {
    if (initialKey === cacheKey && initialData) return initialData;
    const cached = getReadCache(cacheKey);
    return cached ? cached.data : null;
  });
  const [refreshing, setRefreshing] = useState(false);
  const [justAddedIds, setJustAddedIds] = useState<Set<string>>(() => new Set());
  const [justSummarizedIds, setJustSummarizedIds] = useState<Set<string>>(() => new Set());
  const [removingIds, setRemovingIds] = useState<Set<string>>(() => new Set());
  const prevItemsRef = useRef<{ key: string; map: Map<string, boolean> } | null>(null);
  const requestSeq = useRef(0);
  const cacheKeyRef = useRef(cacheKey);
  cacheKeyRef.current = cacheKey;
  const mountedRef = useRef(true);
  const activeRemovalsRef = useRef<Set<string>>(new Set());
  const pendingDataRef = useRef<{ key: string; data: ReadPageData } | null>(null);
  const removalTimersRef = useRef<number[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Seed client cache from SSR props on mount.
  useEffect(() => {
    if (initialKey && initialData && !getReadCache(initialKey)) {
      setReadCache(initialKey, initialData);
    }
  }, [initialKey, initialData]);

  const scheduleCollapse = useCallback((ids: string[], key: string, delayMs: number) => {
    const fresh = ids.filter((id) => !activeRemovalsRef.current.has(id));
    if (fresh.length === 0) return;
    const idSet = new Set(fresh);

    if (prefersReducedMotion()) {
      clearPendingReadRemovals(fresh);
      pruneArticlesFromReadCache(key, idSet);
      if (mountedRef.current && cacheKeyRef.current === key) {
        setData((prev) =>
          prev ? { ...prev, items: prev.items.filter((item) => !idSet.has(item.id)) } : prev,
        );
      }
      return;
    }

    for (const id of fresh) {
      activeRemovalsRef.current.add(id);
    }

    const startCollapse = () => {
      if (!mountedRef.current || cacheKeyRef.current !== key) return;
      setRemovingIds((prev) => {
        const next = new Set(prev);
        for (const id of fresh) next.add(id);
        return next;
      });
      const finishTimer = window.setTimeout(() => {
        clearPendingReadRemovals(fresh);
        pruneArticlesFromReadCache(key, idSet);
        for (const id of fresh) {
          activeRemovalsRef.current.delete(id);
        }
        if (!mountedRef.current || cacheKeyRef.current !== key) return;
        setRemovingIds((prev) => {
          const next = new Set(prev);
          for (const id of fresh) next.delete(id);
          return next;
        });
        if (activeRemovalsRef.current.size === 0 && pendingDataRef.current?.key === key) {
          const latest = pendingDataRef.current.data;
          pendingDataRef.current = null;
          setData(latest);
        } else {
          setData((prev) =>
            prev ? { ...prev, items: prev.items.filter((item) => !idSet.has(item.id)) } : prev,
          );
        }
      }, COLLAPSE_DURATION_MS);
      removalTimersRef.current.push(finishTimer);
    };

    if (delayMs > 0) {
      const delayTimer = window.setTimeout(startCollapse, delayMs);
      removalTimersRef.current.push(delayTimer);
    } else {
      startCollapse();
    }
  }, []);

  const fetchLatest = useCallback(async (key: string) => {
    const seq = ++requestSeq.current;
    const version = beginReadFetch(key);
    setRefreshing(true);
    try {
      const apiUrl = key.replace(/^\/read/, "/api/read");
      const res = await fetch(apiUrl, { cache: "no-store" });
      if (!res.ok) return;
      const next = (await res.json()) as ReadPageData;
      const accepted = setReadCache(key, next, Date.now(), version);
      if (mountedRef.current && seq === requestSeq.current && cacheKeyRef.current === key) {
        if (!accepted) {
          void fetchLatest(key);
        } else if (activeRemovalsRef.current.size > 0) {
          pendingDataRef.current = { key, data: next };
        } else {
          pendingDataRef.current = null;
          setData(next);
        }
      }
    } finally {
      if (mountedRef.current && seq === requestSeq.current) {
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const cached = getReadCache(cacheKey);
    const queuedRemovals = peekPendingReadRemovals(view);
    const presentRemovals = cached
      ? queuedRemovals.filter((id) => cached.data.items.some((item) => item.id === id))
      : [];
    const absentRemovals = queuedRemovals.filter((id) => !presentRemovals.includes(id));
    if (absentRemovals.length > 0) {
      clearPendingReadRemovals(absentRemovals);
    }

    if (cached) {
      setData(cached.data);
      if (presentRemovals.length > 0) {
        scheduleCollapse(presentRemovals, cacheKey, RETURN_COLLAPSE_DELAY_MS);
      }
      if (presentRemovals.length > 0 || isReadStale(cacheKey)) {
        void fetchLatest(cacheKey);
      }
    } else {
      if (queuedRemovals.length > 0) {
        clearPendingReadRemovals(queuedRemovals);
      }
      void fetchLatest(cacheKey);
    }

    return () => {
      for (const timer of removalTimersRef.current) {
        window.clearTimeout(timer);
      }
      removalTimersRef.current = [];
      activeRemovalsRef.current.clear();
      pendingDataRef.current = null;
      setRemovingIds(new Set());
    };
  }, [cacheKey, view, fetchLatest, scheduleCollapse]);

  // Poll gently while any article is actively fetching or summarizing.
  const busy = Boolean(data?.items.some((item) => isBusy(item.status, item.summaryStatus)));
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - started > 5 * 60_000) return clearInterval(timer);
      void fetchLatest(cacheKey);
    }, 3000);
    return () => clearInterval(timer);
  }, [busy, cacheKey, fetchLatest]);

  function navigateRead(href: string) {
    window.history.pushState(null, "", href);
  }

  const handleMutate = useCallback(
    (options?: { removedId?: string }) => {
      markReadCacheStale();
      if (!mountedRef.current) return;
      const currentKey = cacheKeyRef.current;
      if (options?.removedId && currentKey === cacheKey) {
        scheduleCollapse([options.removedId], currentKey, 0);
      }
      void fetchLatest(currentKey);
    },
    [cacheKey, fetchLatest, scheduleCollapse],
  );

  const items = data?.items ?? [];
  const hasMore = data?.hasMore ?? false;
  const folders = data?.folders ?? [];
  const tags = data?.tags ?? [];

  useEffect(() => {
    if (!data) return;
    const nextMap = new Map(data.items.map((item) => [item.id, Boolean(item.tldr)]));
    const prev = prevItemsRef.current;
    prevItemsRef.current = { key: cacheKey, map: nextMap };
    if (!prev || prev.key !== cacheKey) {
      setJustAddedIds(new Set());
      setJustSummarizedIds(new Set());
      return;
    }
    const added: string[] = [];
    const summarized: string[] = [];
    for (const [id, hasTldr] of nextMap) {
      if (!prev.map.has(id)) {
        added.push(id);
      } else if (!prev.map.get(id) && hasTldr) {
        summarized.push(id);
      }
    }
    if (added.length === 0 && summarized.length === 0) return;
    if (added.length > 0) setJustAddedIds(new Set(added));
    if (summarized.length > 0) setJustSummarizedIds(new Set(summarized));
    const timer = window.setTimeout(() => {
      if (added.length > 0) setJustAddedIds(new Set());
      if (summarized.length > 0) setJustSummarizedIds(new Set());
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [data, cacheKey]);
  const folder = folders.find((entry) => entry.id === folderId);
  const filtered = Boolean(query || folder || tag);
  const help = (href: string) => (chunks: React.ReactNode) => <Link href={href}>{chunks}</Link>;
  const empty: Record<LibraryView, React.ReactNode> = {
    inbox: t.rich("empty.inbox", {
      firefox: "Firefox",
      chrome: "Chrome",
      safari: "Safari",
      android: "Android",
      firefoxGuide: help("/help/firefox"),
      chromeGuide: help("/help/chrome"),
      safariGuide: help("/help/safari"),
      androidGuide: help("/help/android"),
      start: help("/help"),
    }),
    favorites: t("empty.favorites", { favorite: tCommon("favorite") }),
    archive: t("empty.archive"),
  };

  return (
    <>
      {savedNotice && (
        <p className="notice success" role="status">
          {savedNotice === "resaved"
            ? t("notices.resaved")
            : savedNotice === "refetching"
              ? t("notices.refetching")
              : t("notices.saved")}
        </p>
      )}
      {sharedNotice === "nolink" && <p className="notice error">{t("notices.sharedNoLink")}</p>}
      <AddUrlForm onSaved={handleMutate} />
      <div className="page-title">
        <div className="page-title-main">
          {query ? (
            <h1>{t("searchView", { view })}</h1>
          ) : (
            <nav className="subtabs" aria-label={t("sectionsLabel")}>
              {(["inbox", "favorites", "archive"] as const).map((section) => (
                <button
                  key={section}
                  type="button"
                  className={view === section ? "active" : undefined}
                  aria-current={view === section ? "page" : undefined}
                  onClick={() => navigateRead(readHref(section))}
                >
                  {tCommon(section)}
                </button>
              ))}
            </nav>
          )}
          {filtered && (
            <span className="muted small">
              {t.rich("filterSummary", {
                filters: `${query ? "q" : ""}${folder ? "f" : ""}${tag ? "t" : ""}`,
                query,
                folder: folder?.name ?? "",
                tag: tag ?? "",
                clear: (chunks) => (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => navigateRead(readHref(view))}
                  >
                    {chunks}
                  </button>
                ),
              })}
            </span>
          )}
        </div>
        <div className="page-title-actions">
          <RefreshButton busy={refreshing} onRefresh={() => void fetchLatest(cacheKey)} />
          <SortMenu
            label="Sort articles"
            value={sort}
            dir={dir}
            options={SORT_OPTIONS}
            onChange={(nextSort, nextDir) => {
              const next: Record<string, string | undefined> = { ...keep };
              if (nextSort === "date" && nextDir === "desc") {
                delete next.sort;
                delete next.dir;
              } else {
                next.sort = nextSort;
                next.dir = nextDir;
              }
              navigateRead(readHref(view, next));
            }}
          />
        </div>
      </div>
      {(folders.length > 0 || tags.length > 0) && (
        <nav className="filters" aria-label={t("filtersLabel")}>
          {folders.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`chip${entry.id === folder?.id ? " active" : ""}`}
              onClick={() => navigateRead(readHref(view, { folder: entry.id === folder?.id ? undefined : entry.id }))}
            >
              {entry.name} <span className="muted">{format.number(entry.count)}</span>
            </button>
          ))}
          {tags
            .filter((entry) => entry.count > 0)
            .map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`chip${entry.name.toLowerCase() === tag?.toLowerCase() ? " active" : ""}`}
                onClick={() =>
                  navigateRead(
                    readHref(view, {
                      tag: entry.name.toLowerCase() === tag?.toLowerCase() ? undefined : entry.name,
                    }),
                  )
                }
              >
                #{entry.name}
              </button>
            ))}
        </nav>
      )}
      {data === null ? (
        <p className="empty muted">Loading…</p>
      ) : items.length === 0 ? (
        <p key={cacheKey} className="empty animate-content">
          {filtered ? t("empty.noMatch") : empty[view]}
        </p>
      ) : (
        <ul key={cacheKey} className="article-list animate-content">
          {items.map((item) => (
            <ArticleCard
              key={item.id}
              item={item}
              from={cacheKey}
              view={view}
              onMutate={handleMutate}
              justAdded={justAddedIds.has(item.id)}
              justSummarized={justSummarizedIds.has(item.id)}
              removing={removingIds.has(item.id)}
            />
          ))}
        </ul>
      )}
      {(hasMore || page > 0) && (
        <nav className="pager" aria-label={t("pager.label")}>
          {page > 0 && (
            <button
              type="button"
              className="button"
              onClick={() => navigateRead(readHref(view, { ...keep, page: page - 1 }))}
            >
              {t("pager.newer")}
            </button>
          )}
          {hasMore && (
            <button
              type="button"
              className="button"
              onClick={() => navigateRead(readHref(view, { ...keep, page: page + 1 }))}
            >
              {t("pager.older")}
            </button>
          )}
        </nav>
      )}
      <ListHistory />
    </>
  );
}
