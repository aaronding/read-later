import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateReadCache, markReadCacheStale, type ReadPageData } from "@/lib/swr-cache";

let currentSearch = "";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(currentSearch),
  useRouter: () => ({ refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: React.ReactNode }) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key;
    t.rich = (key: string) => key;
    return t;
  },
  useFormatter: () => ({
    number: (value: number) => String(value),
  }),
}));

vi.mock("./add-url-form", () => ({
  AddUrlForm: () => null,
}));

vi.mock("./reader-navigation", () => ({
  ListHistory: () => null,
}));

vi.mock("./article-card", () => ({
  ArticleCard: ({
    item,
    onMutate,
  }: {
    item: { id: string; title: string | null };
    onMutate?: (options?: { removedId?: string }) => void;
  }) =>
    React.createElement(
      "li",
      { "data-article-id": item.id },
      React.createElement("span", null, item.title),
      React.createElement(
        "button",
        {
          type: "button",
          "data-archive-id": item.id,
          onClick: () => onMutate?.({ removedId: item.id }),
        },
        "archive",
      ),
    ),
}));

import { ReadClientView } from "./read-client-view";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makePage(articles: Array<{ id: string; title: string }>): ReadPageData {
  return {
    items: articles.map(({ id, title }) => ({
      id,
      url: `https://example.com/${id}`,
      title,
      siteName: "Example",
      status: "ready",
      error: null,
      errorMessage: null,
      favorite: false,
      archivedAt: null,
      readAt: null,
      savedAt: "2026-12-25T00:00:00.000Z",
      readingMinutes: 3,
      previewOnly: false,
      folderName: null,
      tldr: null,
      summaryStatus: "ready",
      summaryError: null,
      summaryErrorMessage: null,
    })),
    hasMore: false,
    folders: [],
    tags: [],
  };
}

function jsonResponse(payload: ReadPageData): Response {
  return {
    ok: true,
    json: async () => payload,
  } as Response;
}

describe("ReadClientView cache ordering", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalNavigator = globalThis.navigator;
  const originalFetch = globalThis.fetch;
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;

  let dom: JSDOM;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "https://example.com/read?view=favorites",
    });
    (globalThis as { window?: unknown }).window = dom.window;
    (globalThis as { document?: unknown }).document = dom.window.document;
    Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    invalidateReadCache();
    currentSearch = "view=favorites";
    container = dom.window.document.getElementById("root") as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    invalidateReadCache();
    dom.window.close();
    (globalThis as { window?: unknown }).window = originalWindow;
    (globalThis as { document?: unknown }).document = originalDocument;
    Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
    globalThis.fetch = originalFetch;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnv;
  });

  async function renderView(search: string) {
    currentSearch = search;
    await act(async () => {
      root.render(React.createElement(ReadClientView));
    });
  }

  it("keeps the newer Favorites response cached when two Favorites requests resolve in reverse order", async () => {
    const requests: Array<{ url: string; response: Deferred<Response> }> = [];
    globalThis.fetch = vi.fn((input: string | URL | Request) => {
      const url = String(input);
      const response = deferred<Response>();
      requests.push({ url, response });
      return response.promise;
    }) as typeof fetch;

    // 1. Open Favorites -> starts Favorites request #1 (slow).
    await renderView("view=favorites");
    expect(requests.map((r) => r.url)).toEqual(["/api/read?view=favorites"]);

    // 2. Leave Favorites for Inbox, then return to Favorites before request #1 settles -> starts Favorites request #2.
    await renderView("");
    expect(requests.map((r) => r.url)).toEqual(["/api/read?view=favorites", "/api/read"]);
    await act(async () => {
      requests[1]!.response.resolve(jsonResponse(makePage([{ id: "inbox-1", title: "Inbox article" }])));
    });
    expect(container.textContent).toContain("Inbox article");

    await renderView("view=favorites");
    expect(requests.map((r) => r.url)).toEqual([
      "/api/read?view=favorites",
      "/api/read",
      "/api/read?view=favorites",
    ]);

    // 3. Resolve Favorites request #2 (newer) FIRST, then request #1 (older) SECOND.
    await act(async () => {
      requests[2]!.response.resolve(jsonResponse(makePage([{ id: "fav-new", title: "Newer favorite" }])));
    });
    expect(container.textContent).toContain("Newer favorite");

    await act(async () => {
      requests[0]!.response.resolve(jsonResponse(makePage([{ id: "fav-old", title: "Older favorite" }])));
    });
    expect(container.textContent).toContain("Newer favorite");
    expect(container.textContent).not.toContain("Older favorite");

    // 4. Leave Favorites and return -> must still show Newer favorite from cache without refetching.
    await renderView("");
    expect(container.textContent).toContain("Inbox article");

    await renderView("view=favorites");
    expect(container.textContent).toContain("Newer favorite");
    expect(container.textContent).not.toContain("Older favorite");
    expect(requests).toHaveLength(3);
  });

  it("starts a replacement fetch in place when invalidation rejects the active Favorites load", async () => {
    const requests: Array<{ url: string; response: Deferred<Response> }> = [];
    globalThis.fetch = vi.fn((input: string | URL | Request) => {
      const url = String(input);
      const response = deferred<Response>();
      requests.push({ url, response });
      return response.promise;
    }) as typeof fetch;

    // 1. Load Inbox first.
    await renderView("");
    expect(requests.map((r) => r.url)).toEqual(["/api/read"]);
    await act(async () => {
      requests[0]!.response.resolve(jsonResponse(makePage([{ id: "inbox-1", title: "Inbox article" }])));
    });
    expect(container.textContent).toContain("Inbox article");

    // 2. Switch to uncached Favorites and invalidate while Favorites is still loading (e.g. late markOpenedAction).
    await renderView("view=favorites");
    expect(requests.map((r) => r.url)).toEqual(["/api/read", "/api/read?view=favorites"]);

    markReadCacheStale();

    // 3. Resolving the rejected request must not apply stale data and must immediately start a replacement fetch.
    await act(async () => {
      requests[1]!.response.resolve(jsonResponse(makePage([{ id: "fav-stale", title: "Pre-invalidation favorite" }])));
    });
    expect(container.textContent).not.toContain("Pre-invalidation favorite");
    expect(requests.map((r) => r.url)).toEqual([
      "/api/read",
      "/api/read?view=favorites",
      "/api/read?view=favorites",
    ]);

    // 4. Staying on Favorites, the replacement response populates the view and cache.
    await act(async () => {
      requests[2]!.response.resolve(jsonResponse(makePage([{ id: "fav-fresh", title: "Fresh favorite" }])));
    });
    expect(container.textContent).toContain("Fresh favorite");
    expect(container.textContent).not.toContain("Inbox article");
    expect(container.textContent).not.toContain("Pre-invalidation favorite");
  });
});
