import { redirect } from "next/navigation";
import { serializeArticleItem } from "@/app/api/read/route";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth";
import { listFolders } from "@/lib/folders";
import { lastPage, listArticles, parseLibrarySort, type LibraryView } from "@/lib/library";
import { readHref } from "@/lib/reader-origin";
import { allTags } from "@/lib/tags";
import { ReadClientView } from "./read-client-view";

export async function LibraryPage({
  view,
  searchParams,
}: {
  view: LibraryView;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser(readHref(view));
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.slice(0, 200) : "";
  const page = Math.max(0, Number.parseInt(typeof params.page === "string" ? params.page : "0", 10) || 0);
  const folderId = typeof params.folder === "string" ? params.folder : undefined;
  const tag = typeof params.tag === "string" ? params.tag.slice(0, 60) : undefined;
  const { sort, dir } = parseLibrarySort(params.sort, params.dir);
  const db = getDb();
  const [{ items, hasMore }, folders, tags] = await Promise.all([
    listArticles(db, user.id, { view, query, page, folderId, tag, sort, dir }),
    listFolders(db, user.id),
    allTags(db, user.id),
  ]);
  const folder = folders.find((entry) => entry.id === folderId);
  const keep = {
    ...(query ? { q: query } : {}),
    ...(folder ? { folder: folder.id } : {}),
    ...(tag ? { tag } : {}),
    ...(sort !== "date" || dir !== "desc" ? { sort, dir } : {}),
  };
  const address = (at: number) => readHref(view, { ...keep, ...(at > 0 ? { page: at } : {}) });
  if (items.length === 0 && page > 0) {
    const last = await lastPage(db, user.id, { view, query, folderId, tag });
    if (last < page) redirect(address(last));
  }
  const from = address(page);
  return (
    <ReadClientView
      initialKey={from}
      initialData={{
        items: items.map(serializeArticleItem),
        hasMore,
        folders,
        tags,
      }}
    />
  );
}
