"use client";

import { useRouter } from "next/navigation";
import type { LibrarySortOrder, LibraryView } from "@/lib/library";
import { SortMenu } from "./sort-menu";

const OPTIONS = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "title", label: "Title A–Z" },
] as const;

export function LibrarySort({
  view,
  sort,
  keep,
}: {
  view: LibraryView;
  sort: LibrarySortOrder;
  keep: Record<string, string>;
}) {
  const router = useRouter();
  return (
    <SortMenu
      label="Sort articles"
      value={sort}
      options={OPTIONS}
      onChange={(next) => {
        const params = new URLSearchParams(keep);
        if (next === "newest") params.delete("sort");
        else params.set("sort", next);
        const qs = params.toString();
        router.push(`/${view}${qs ? `?${qs}` : ""}`);
      }}
    />
  );
}
