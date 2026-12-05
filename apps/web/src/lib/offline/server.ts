import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import { articles, summaries } from "@/db/schema";
import { deleteArticle, setArchived, setFavorite, shownSummary } from "@/lib/library";
import {
  copyVersion,
  type AutoKeepLimit,
  type HaveVersions,
  type OfflineAction,
  type OfflineCopy,
  type OfflineSync,
} from "./copy";

/**
 * Replays actions a user took while offline (Archive, Favorite, Delete), in
 * order and strictly scoped to `userId`. Returns the ids of applied actions so
 * the browser can clear them from its queue.
 */
export async function applyOfflineActions(db: Db, userId: string, actions: OfflineAction[]): Promise<string[]> {
  const applied: string[] = [];
  for (const item of actions) {
    switch (item.action) {
      case "archive":
        await setArchived(db, userId, item.articleId, true);
        break;
      case "unarchive":
        await setArchived(db, userId, item.articleId, false);
        break;
      case "favorite":
        await setFavorite(db, userId, item.articleId, true);
        break;
      case "unfavorite":
        await setFavorite(db, userId, item.articleId, false);
        break;
      case "delete":
        await deleteArticle(db, userId, item.articleId);
        break;
    }
    applied.push(item.id);
  }
  return applied;
}

/**
 * The copies a browser should keep, for the articles it asked about (plus the
 * newest unread ready Inbox articles when `autoKeepLimit > 0`): those whose
 * version differs from the one it has, and the ids of those the user no longer
 * has. Only the user's own articles; another user's id reads as gone.
 */
export async function loadOfflineCopies(
  db: Db,
  userId: string,
  have: HaveVersions,
  options: { autoKeepLimit?: AutoKeepLimit } = {},
): Promise<OfflineSync> {
  const autoKeepLimit = options.autoKeepLimit ?? 0;
  let autoKeepIds: string[] | undefined;
  const requestedHave: HaveVersions = { ...have };

  if (autoKeepLimit > 0) {
    const inbox = await db
      .select({ id: articles.id })
      .from(articles)
      .where(
        and(
          eq(articles.userId, userId),
          isNull(articles.archivedAt),
          isNull(articles.readAt),
          eq(articles.status, "ready"),
        ),
      )
      .orderBy(desc(articles.savedAt), desc(articles.createdAt))
      .limit(autoKeepLimit);
    autoKeepIds = inbox.map((row) => row.id);
    for (const id of autoKeepIds) {
      if (!Object.prototype.hasOwnProperty.call(requestedHave, id)) {
        requestedHave[id] = null;
      }
    }
  }

  const ids = Object.keys(requestedHave);
  if (ids.length === 0) return { copies: [], removed: [], ...(autoKeepIds ? { autoKeepIds } : {}) };

  // First only what the versions need, so unchanged articles cost no text.
  const [rows, summaryRows] = await Promise.all([
    db
      .select({ id: articles.id, updatedAt: articles.updatedAt, summaryModel: articles.summaryModel })
      .from(articles)
      .where(and(eq(articles.userId, userId), inArray(articles.id, ids))),
    db
      .select()
      .from(summaries)
      .where(and(eq(summaries.userId, userId), inArray(summaries.articleId, ids))),
  ]);
  const found = new Set(rows.map((row) => row.id));
  const removed = Object.keys(have).filter((id) => !found.has(id));

  const shown = new Map<string, (typeof summaryRows)[number] | undefined>();
  const changed: string[] = [];
  for (const row of rows) {
    const own = summaryRows.filter((summary) => summary.articleId === row.id);
    const summary = shownSummary(row, own);
    const ready = summary?.status === "ready" ? summary : undefined;
    shown.set(row.id, ready);
    if (requestedHave[row.id] !== copyVersion(row.updatedAt, ready)) changed.push(row.id);
  }
  if (changed.length === 0) return { copies: [], removed, ...(autoKeepIds ? { autoKeepIds } : {}) };

  const full = await db
    .select()
    .from(articles)
    .where(and(eq(articles.userId, userId), inArray(articles.id, changed)));
  const copies = full.map((article): OfflineCopy => {
    const summary = shown.get(article.id);
    return {
      id: article.id,
      version: copyVersion(article.updatedAt, summary),
      url: article.url,
      title: article.title,
      siteName: article.siteName,
      author: article.author,
      lang: article.lang,
      publishedAt: article.publishedAt?.toISOString() ?? null,
      savedAt: article.savedAt.toISOString(),
      readingMinutes: article.readingMinutes,
      previewOnly: article.previewOnly,
      favorite: article.favorite,
      archived: Boolean(article.archivedAt),
      contentHtml: article.contentHtml,
      excerpt: article.excerpt,
      summary: summary
        ? {
            model: summary.model,
            language: summary.language,
            tldr: summary.tldr,
            keyPoints: summary.keyPoints,
            partial: summary.partial,
          }
        : null,
    };
  });
  return { copies, removed, ...(autoKeepIds ? { autoKeepIds } : {}) };
}
