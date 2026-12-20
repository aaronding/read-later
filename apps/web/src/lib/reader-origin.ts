import { safeRedirectPath } from "./redirects";

// Where the reader goes back to. A list links to an article with its own
// address in `from`, search, folder, tag and page included, and the reader
// goes back there (see docs/decisions.md).

/** The lists an article can be opened from. */
export const READER_ORIGINS = ["inbox", "favorites", "archive", "triage"] as const;
export type ReaderOrigin = (typeof READER_ORIGINS)[number];
export type ReadListView = "inbox" | "favorites" | "archive";

export interface ReaderBack {
  list: ReaderOrigin;
  /** The list's address, such as "/read?view=favorites&tag=css&page=1". */
  href: string;
}

/** Parse a `view` query parameter into a valid Read list view (defaults to "inbox"). */
export function parseReadView(value: unknown): ReadListView {
  if (value === "favorites" || value === "archive") return value;
  return "inbox";
}

/** Build a `/read` URL for a view and optional query parameters. */
export function readHref(
  view: ReadListView = "inbox",
  params?: Record<string, string | number | undefined>,
): string {
  const search = new URLSearchParams();
  if (view !== "inbox") search.set("view", view);
  if (params) {
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined && val !== "" && key !== "view") {
        search.set(key, String(val));
      }
    }
  }
  const qs = search.toString();
  return qs ? `/read?${qs}` : "/read";
}

/** The reader's address for an article opened from the list at `from`. */
export function articleHref(id: string, from: string): string {
  return `/articles/${id}?${new URLSearchParams({ from })}`;
}

/** The list a `from` value names, or null when it names none of them. */
export function originList(from: unknown): ReaderBack | null {
  const href = safeRedirectPath(from, "").replace(/#.*/s, "");
  if (href === "/read" || href.startsWith("/read?")) {
    const qs = href.includes("?") ? href.slice(href.indexOf("?") + 1) : "";
    const list = parseReadView(new URLSearchParams(qs).get("view"));
    return { list, href };
  }
  const list = READER_ORIGINS.find((name) => href === `/${name}` || href.startsWith(`/${name}?`));
  return list ? { list, href } : null;
}

/** Where the reader goes back to: the list it was opened from, else the list the article is in. */
export function readerBack(from: unknown, archived: boolean): ReaderBack {
  return (
    originList(from) ??
    (archived ? { list: "archive", href: readHref("archive") } : { list: "inbox", href: readHref("inbox") })
  );
}
