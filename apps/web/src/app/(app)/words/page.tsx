import type { Metadata } from "next";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth";
import { getWordbookSettings, listWordbookEntries, serializeWordEntry } from "@/lib/wordbook";
import { WordbookView, type WordSortField, type WordsView } from "@/components/wordbook-view";
import type { SortDirection } from "@/components/sort-menu";

export const metadata: Metadata = {
  title: "Words",
};

function parseWordsView(value: unknown): WordsView {
  if (value === "learning" || value === "known") return value;
  return "all";
}

function parseWordsSort(sort: unknown, dir: unknown): { sort: WordSortField; dir: SortDirection } {
  const field: WordSortField = sort === "lookups" || sort === "term" ? sort : "date";
  const direction: SortDirection =
    dir === "asc" || dir === "desc" ? dir : field === "term" ? "asc" : "desc";
  return { sort: field, dir: direction };
}

export default async function WordsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser("/words");
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.slice(0, 200) : "";
  const view = parseWordsView(params.view);
  const tag = typeof params.tag === "string" && params.tag.trim() ? params.tag.slice(0, 60) : null;
  const { sort, dir } = parseWordsSort(params.sort, params.dir);
  const db = getDb();
  const [rows, prefs] = await Promise.all([
    listWordbookEntries(db, user.id),
    getWordbookSettings(db, user.id),
  ]);
  return (
    <WordbookView
      initialWords={rows.map(serializeWordEntry)}
      initialPrefs={prefs}
      initialQuery={query}
      initialView={view}
      initialTag={tag}
      initialSort={sort}
      initialDir={dir}
    />
  );
}
