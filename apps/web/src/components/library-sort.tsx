"use client";

import { useRouter } from "next/navigation";
import type { LibrarySortDir, LibrarySortField, LibraryView } from "@/lib/library";
import { readHref } from "@/lib/reader-origin";
import { SortMenu } from "./sort-menu";

const OPTIONS = [
  { value: "date", label: "Date" },
  { value: "title", label: "Title" },
] as const;

export function LibrarySort({
  view,
  sort,
  dir,
  keep,
}: {
  view: LibraryView;
  sort: LibrarySortField;
  dir: LibrarySortDir;
  keep: Record<string, string>;
}) {
  const router = useRouter();
  return (
    <SortMenu
      label="Sort articles"
      value={sort}
      dir={dir}
      options={OPTIONS}
      onChange={(nextSort, nextDir) => {
        const next: Record<string, string | undefined> = { ...keep };
        if (nextSort === "date" && nextDir === "desc") {
          delete next.sort;
          delete next.dir;
        } else {
          next.sort = nextSort;
          next.dir = nextDir;
        }
        router.push(readHref(view, next));
      }}
    />
  );
}
