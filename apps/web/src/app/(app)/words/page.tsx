import type { Metadata } from "next";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth";
import { getWordbookSettings, listWordbookEntries, serializeWordEntry } from "@/lib/wordbook";
import { WordbookView } from "@/components/wordbook-view";

export const metadata: Metadata = {
  title: "Words",
};

export default async function WordsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser("/words");
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.slice(0, 200) : "";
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
    />
  );
}
