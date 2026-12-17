"use client";

import { useRouter } from "next/navigation";
import type { LibrarySortOrder, LibraryView } from "@/lib/library";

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
    <select
      className="wb-sort"
      aria-label="Sort articles"
      value={sort}
      onChange={(e) => {
        const next = e.target.value as LibrarySortOrder;
        const params = new URLSearchParams(keep);
        if (next === "newest") params.delete("sort");
        else params.set("sort", next);
        const qs = params.toString();
        router.push(`/${view}${qs ? `?${qs}` : ""}`);
      }}
    >
      <option value="newest">Newest</option>
      <option value="oldest">Oldest</option>
      <option value="title">Title A–Z</option>
    </select>
  );
}
