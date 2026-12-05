// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { capturePage } from "./capture";

function extractYoutubePayload(html: string): Record<string, unknown> {
  const match = /<template id="readsooner-youtube-data">([\s\S]*?)<\/template>/.exec(html);
  expect(match?.[1]).toBeTruthy();
  const raw = match![1]!
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
  return JSON.parse(raw) as Record<string, unknown>;
}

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

  it("embeds YouTube metadata and captions in a compact HTML document", async () => {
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
    document.body.innerHTML = `<main>Giant YouTube Polymer Shell</main>`;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/timedtext")) {
        return new Response(
          JSON.stringify({
            events: [
              { tStartMs: 0, segs: [{ utf8: "Hello everyone." }] },
              { tStartMs: 12000, segs: [{ utf8: "Welcome to the talk." }] },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await capturePage();
      expect(result.html).toContain('<link rel="canonical" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">');
      expect(result.html).not.toContain("Giant YouTube Polymer Shell");
      const payload = extractYoutubePayload(result.html);
      expect(payload).toMatchObject({
        videoId: "dQw4w9WgXcQ",
        title: "Sample Talk",
        channel: "Channel Name",
        durationSeconds: 125,
        captions: [
          { startSec: 0, text: "Hello everyone." },
          { startSec: 12, text: "Welcome to the talk." },
        ],
      });
    } finally {
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("uses InnerTube get_transcript when timedtext returns an empty 200 body", async () => {
    const urlSpy = vi.spyOn(document, "URL", "get").mockReturnValue("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const player = {
      videoDetails: { videoId: "dQw4w9WgXcQ", title: "PO Token Video", author: "Host", lengthSeconds: "90" },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en", languageCode: "en" }],
        },
      },
    };
    const initialData = {
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              continuationItemRenderer: {
                continuationEndpoint: {
                  getTranscriptEndpoint: { clickTrackingParams: "abc", params: "CgtkUXc0dzlXZ1hjUQ==" },
                },
              },
            },
          },
        },
      ],
    };
    document.head.innerHTML =
      `<script>ytcfg.set({"INNERTUBE_API_KEY":"TESTKEY","INNERTUBE_CLIENT_VERSION":"2.20260101.00.00"});</script>` +
      `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>` +
      `<script>var ytInitialData = ${JSON.stringify(initialData)};</script>`;
    document.body.innerHTML = `<main></main>`;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/youtubei/v1/get_transcript")) {
        return new Response(
          JSON.stringify({
            actions: [
              {
                updateEngagementPanelAction: {
                  content: {
                    transcriptRenderer: {
                      content: {
                        transcriptSearchPanelRenderer: {
                          body: {
                            transcriptSegmentListRenderer: {
                              initialSegments: [
                                {
                                  transcriptSegmentRenderer: {
                                    startMs: "5000",
                                    snippet: { runs: [{ text: "Fetched via get_transcript." }] },
                                  },
                                },
                              ],
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await capturePage();
      const payload = extractYoutubePayload(result.html);
      expect(payload.captions).toEqual([{ startSec: 5, text: "Fetched via get_transcript." }]);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/youtubei/v1/get_transcript?key=TESTKEY"),
        expect.objectContaining({ method: "POST", credentials: "include" }),
      );
    } finally {
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("reads an already-open transcript panel from the DOM without extra network calls", async () => {
    const urlSpy = vi.spyOn(document, "URL", "get").mockReturnValue("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const player = { videoDetails: { videoId: "dQw4w9WgXcQ", title: "DOM Panel Video", author: "Host" } };
    document.head.innerHTML = `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`;
    document.body.innerHTML = `
      <ytd-engagement-panel-section-list-renderer target-id="engagement-panel-searchable-transcript" visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED">
        <transcript-segment-view-model>
          <div class="ytwTranscriptSegmentViewModelTimestamp">1:05</div>
          <span class="yt-core-attributed-string" role="text">Read straight from the open panel.</span>
        </transcript-segment-view-model>
      </ytd-engagement-panel-section-list-renderer>`;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await capturePage();
      const payload = extractYoutubePayload(result.html);
      expect(payload.captions).toEqual([{ startSec: 65, text: "Read straight from the open panel." }]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("preserves YouTube metadata template even when all caption requests return empty 200 bodies", async () => {
    const urlSpy = vi.spyOn(document, "URL", "get").mockReturnValue("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const player = {
      videoDetails: { videoId: "dQw4w9WgXcQ", title: "No Captions Talk", author: "Host", shortDescription: "Desc" },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en", languageCode: "en" }],
        },
      },
    };
    document.head.innerHTML = `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`;
    document.body.innerHTML = `<main></main>`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    try {
      const result = await capturePage();
      const payload = extractYoutubePayload(result.html);
      expect(payload).toMatchObject({
        videoId: "dQw4w9WgXcQ",
        title: "No Captions Talk",
        channel: "Host",
        captions: [],
      });
    } finally {
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
