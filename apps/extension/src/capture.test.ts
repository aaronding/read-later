// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { capturePage } from "./capture";

describe("capturePage", () => {
  it("returns the page without script, style and noscript, and leaves the page alone", async () => {
    document.head.innerHTML = `<style>p{color:red}</style><script>var tracking = 1;</script><link rel="canonical" href="https://example.com/story">`;
    document.title = "A story";
    document.body.innerHTML = `<article><p>Hello there.</p><noscript><img src="pixel.gif"></noscript><script>alert(1)</script></article>`;
    const result = await capturePage();
    expect(result.title).toBe("A story");
    expect(result.url).toBe(document.URL);
    expect(result.html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(result.html).toContain("<p>Hello there.</p>");
    expect(result.html).toContain('rel="canonical"');
    for (const removed of ["<script", "<style", "<noscript", "tracking", "pixel.gif"]) {
      expect(result.html).not.toContain(removed);
    }
    // The live page still has its scripts.
    expect(document.querySelectorAll("script")).toHaveLength(2);
  });

  it("embeds YouTube metadata and captions inside a template on YouTube watch pages", async () => {
    const urlSpy = vi.spyOn(document, "URL", "get").mockReturnValue("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const player = {
      videoDetails: {
        videoId: "dQw4w9WgXcQ",
        title: "Sample Talk",
        author: "Channel Name",
        shortDescription: "Talk description.",
        lengthSeconds: "125",
      },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en", languageCode: "en" }],
        },
      },
    };
    document.head.innerHTML = `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`;
    document.body.innerHTML = `<main>YouTube shell</main>`;
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          events: [
            { tStartMs: 0, segs: [{ utf8: "Hello everyone." }] },
            { tStartMs: 12000, segs: [{ utf8: "Welcome to the talk." }] },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await capturePage();
      expect(result.html).toContain('<template id="readsooner-youtube-data">');
      expect(result.html).toContain("Sample Talk");
      expect(result.html).toContain("Welcome to the talk.");
    } finally {
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
