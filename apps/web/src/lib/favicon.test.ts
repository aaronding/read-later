import { describe, expect, it } from "vitest";
import { displayHostname, faviconHost, faviconUrl, isEmailUrl } from "./favicon";

describe("faviconHost", () => {
  it("returns the normalized hostname for public http and https URLs", () => {
    expect(faviconHost("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("www.youtube.com");
    expect(faviconHost("https://newsletter.maartengrootendorst.com/p/visual-guide")).toBe("newsletter.maartengrootendorst.com");
    expect(faviconHost("http://News.Slashdot.org/story/123")).toBe("news.slashdot.org");
    expect(faviconHost("https://x.com./user/status/1")).toBe("x.com");
  });

  it("ignores email, local, private, IP and malformed URLs", () => {
    for (const url of [
      "mailto:news@example.com",
      "email:0123456789abcdef",
      "http://localhost:3000/article",
      "http://app.localhost/article",
      "http://printer.local/",
      "https://service.internal/doc",
      "http://127.0.0.1/page",
      "http://[::1]/page",
      "javascript:alert(1)",
      "not a url",
      "",
    ]) {
      expect(faviconHost(url), url).toBeNull();
    }
  });
});

describe("faviconUrl", () => {
  it("builds a 32px favicon URL for public hosts and returns null otherwise", () => {
    expect(faviconUrl("https://x.com/addyosmani/status/123")).toBe(
      "https://www.google.com/s2/favicons?domain=x.com&sz=32",
    );
    expect(faviconUrl("mailto:digest@example.com")).toBeNull();
  });
});

describe("isEmailUrl", () => {
  it("recognizes mailto and email schemes", () => {
    expect(isEmailUrl("mailto:news@example.com")).toBe(true);
    expect(isEmailUrl("email:abc123")).toBe(true);
    expect(isEmailUrl("https://example.com/newsletter")).toBe(false);
  });
});

describe("displayHostname", () => {
  it("strips leading www. and falls back to the raw value for non-web URLs", () => {
    expect(displayHostname("https://www.youtube.com/watch?v=1")).toBe("youtube.com");
    expect(displayHostname("https://news.slashdot.org/story/1")).toBe("news.slashdot.org");
    expect(displayHostname("mailto:news@example.com")).toBe("mailto:news@example.com");
    expect(displayHostname("not a url")).toBe("not a url");
  });
});
