import { describe, expect, it } from "vitest";
import { articleHref, originList, parseReadView, readerBack, readHref } from "./reader-origin";

describe("readHref & parseReadView", () => {
  it("builds /read URLs cleanly", () => {
    expect(readHref("inbox")).toBe("/read");
    expect(readHref("favorites")).toBe("/read?view=favorites");
    expect(readHref("archive", { q: "rust", page: 2 })).toBe("/read?view=archive&q=rust&page=2");
    expect(readHref("inbox", { tag: "css", page: undefined })).toBe("/read?tag=css");
  });

  it("parses valid views and defaults to inbox", () => {
    expect(parseReadView("favorites")).toBe("favorites");
    expect(parseReadView("archive")).toBe("archive");
    expect(parseReadView("inbox")).toBe("inbox");
    expect(parseReadView("other")).toBe("inbox");
    expect(parseReadView(undefined)).toBe("inbox");
  });
});

describe("articleHref", () => {
  it("carries the list's whole address", () => {
    expect(articleHref("abc", "/read?view=favorites&tag=css&page=1")).toBe(
      "/articles/abc?from=%2Fread%3Fview%3Dfavorites%26tag%3Dcss%26page%3D1",
    );
  });
});

describe("originList", () => {
  it("knows /read views and legacy paths with their search, filters and page", () => {
    expect(originList("/read")).toEqual({ list: "inbox", href: "/read" });
    expect(originList("/read?view=favorites&tag=css&page=1")).toEqual({
      list: "favorites",
      href: "/read?view=favorites&tag=css&page=1",
    });
    expect(originList("/read?view=archive&q=rust")).toEqual({
      list: "archive",
      href: "/read?view=archive&q=rust",
    });
    expect(originList("/inbox")).toEqual({ list: "inbox", href: "/inbox" });
    expect(originList("/favorites?tag=css&page=1")).toEqual({ list: "favorites", href: "/favorites?tag=css&page=1" });
    expect(originList("/archive?q=rust")).toEqual({ list: "archive", href: "/archive?q=rust" });
    expect(originList("/triage")).toEqual({ list: "triage", href: "/triage" });
  });

  it("drops a fragment", () => {
    expect(originList("/read#top")).toEqual({ list: "inbox", href: "/read" });
  });

  it("refuses anything else", () => {
    for (const value of [
      "/settings",
      "/reader",
      "/inboxes",
      "/articles/abc",
      "//evil.com/read",
      "https://evil.com/read",
      "read",
      "",
      null,
      ["/read"],
    ]) {
      expect(originList(value), String(value)).toBeNull();
    }
  });
});

describe("readerBack", () => {
  it("goes back to the list the article was opened from", () => {
    expect(readerBack("/read?view=favorites", true)).toEqual({ list: "favorites", href: "/read?view=favorites" });
  });

  it("otherwise goes to the list the article is in", () => {
    expect(readerBack(undefined, false)).toEqual({ list: "inbox", href: "/read" });
    expect(readerBack("/settings", true)).toEqual({ list: "archive", href: "/read?view=archive" });
  });
});
