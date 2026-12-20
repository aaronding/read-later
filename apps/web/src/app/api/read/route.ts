import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { listFolders } from "@/lib/folders";
import { listArticles, parseLibrarySort, type ArticleListItem } from "@/lib/library";
import { parseReadView } from "@/lib/reader-origin";
import { allTags } from "@/lib/tags";

export interface SerializedArticleItem extends Omit<ArticleListItem, "savedAt" | "readAt" | "archivedAt"> {
  savedAt: string;
  readAt: string | null;
  archivedAt: string | null;
}

export function serializeArticleItem(item: ArticleListItem): SerializedArticleItem {
  return {
    ...item,
    savedAt: item.savedAt.toISOString(),
    readAt: item.readAt ? item.readAt.toISOString() : null,
    archivedAt: item.archivedAt ? item.archivedAt.toISOString() : null,
  };
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const view = parseReadView(searchParams.get("view"));
  const query = (searchParams.get("q") ?? "").slice(0, 200);
  const page = Math.max(0, Number.parseInt(searchParams.get("page") ?? "0", 10) || 0);
  const folderId = searchParams.get("folder") || undefined;
  const tag = searchParams.get("tag")?.slice(0, 60) || undefined;
  const { sort, dir } = parseLibrarySort(searchParams.get("sort"), searchParams.get("dir"));

  const db = getDb();
  const [{ items, hasMore }, folders, tags] = await Promise.all([
    listArticles(db, user.id, { view, query, page, folderId, tag, sort, dir }),
    listFolders(db, user.id),
    allTags(db, user.id),
  ]);

  return NextResponse.json({
    items: items.map(serializeArticleItem),
    hasMore,
    folders,
    tags,
  });
}
