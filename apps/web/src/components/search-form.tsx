"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { LibraryView } from "@/lib/library";

const VIEWS: LibraryView[] = ["inbox", "favorites", "archive"];

/** Searches the active tab (Read or Words); from other pages it searches Read (Inbox). */
export function SearchForm({ query, id = "search" }: { query?: string; id?: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const inWords = pathname.startsWith("/words");
  const view = VIEWS.find((name) => pathname.startsWith(`/${name}`)) ?? "inbox";
  const action = inWords ? "/words" : `/${view}`;
  const label = inWords ? "Search Words" : "Search Read";
  const currentQuery = query ?? searchParams.get("q") ?? "";

  return (
    <form action={action} method="get" role="search">
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <input
        key={`${action}:${currentQuery}`}
        id={id}
        name="q"
        type="search"
        placeholder={label}
        defaultValue={currentQuery}
      />
    </form>
  );
}
