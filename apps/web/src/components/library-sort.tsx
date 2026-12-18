"use client";

import { useRouter } from "next/navigation";
import type { LibrarySortDir, LibrarySortField, LibraryView } from "@/lib/library";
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
        const params = new URLSearchParams(keep);
        if (nextSort === "date" && nextDir === "desc") {
          params.delete("sort");
          params.delete("dir");
        } else {
          params.set("sort", nextSort);
          params.set("dir", nextDir);
        }
        const qs = params.toString();
        router.push(`/${view}${qs ? `?${qs}` : ""}`);
      }}
    />
  );
}
