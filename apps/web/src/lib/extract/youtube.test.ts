import { describe, expect, it } from "vitest";
import { extractArticle } from "./extract";
import {
  YOUTUBE_CAPTURE_ID,
  formatTimestamp,
  groupTranscriptParagraphs,
  mergeYoutubeMeta,
  parseExtensionYoutubeCapture,
  parseGeminiYoutubeTranscript,
  parseYoutubeCaptionsJson3,
  parseYoutubeCaptionsXml,
  parseYoutubeOembed,
  parseYoutubePlayerResponse,
  parseYoutubeWatchHtml,
  pickCaptionTrack,
  youtubeOembedUrl,
  youtubeVideoId,
  youtubeVideoPage,
} from "./youtube";

const VID = "dQw4w9WgXcQ";

describe("youtubeVideoId", () => {
  it("recognizes watch, youtu.be, shorts, live and mobile YouTube URLs", () => {
    expect(youtubeVideoId(`https://www.youtube.com/watch?v=${VID}&t=30`)).toBe(VID);
    expect(youtubeVideoId(`https://m.youtube.com/watch?v=${VID}`)).toBe(VID);
    expect(youtubeVideoId(`https://youtu.be/${VID}?si=123`)).toBe(VID);
    expect(youtubeVideoId(`https://www.youtube.com/shorts/${VID}`)).toBe(VID);
    expect(youtubeVideoId(`https://www.youtube.com/live/${VID}`)).toBe(VID);
  });

  it("ignores non-video YouTube pages and other domains", () => {
    expect(youtubeVideoId("https://www.youtube.com/")).toBeNull();
    expect(youtubeVideoId("https://www.youtube.com/watch?v=short")).toBeNull();
    expect(youtubeVideoId("https://example.com/watch?v=" + VID)).toBeNull();
  });
});

describe("YouTube caption parsing and transcript formatting", () => {
  it("parses json3 and XML captions and prefers manual in the spoken language over other tracks", () => {
    const picked = pickCaptionTrack([
      { baseUrl: "https://youtube.com/ar", languageCode: "ar" },
      { baseUrl: "https://youtube.com/asr", languageCode: "en", kind: "asr" },
      { baseUrl: "https://youtube.com/manual", languageCode: "en" },
    ]);
    expect(picked?.baseUrl).toBe("https://youtube.com/manual");

    const json3 = parseYoutubeCaptionsJson3({
      events: [
        { tStartMs: 1200, segs: [{ utf8: "Hello " }, { utf8: "world." }] },
        { tStartMs: 5000, segs: [{ utf8: "\n" }] },
        { tStartMs: 65000, segs: [{ utf8: "Second minute." }] },
      ],
    });
    expect(json3).toEqual([
      { startSec: 1, text: "Hello world." },
      { startSec: 65, text: "Second minute." },
    ]);

    const xml = `<transcript><text start="2.5">First line.</text><text start="14.2">Second line.</text></transcript>`;
    expect(parseYoutubeCaptionsXml(xml)).toEqual([
      { startSec: 2, text: "First line." },
      { startSec: 14, text: "Second line." },
    ]);
  });

  it("formats timestamps and groups cues into readable paragraphs", () => {
    expect(formatTimestamp(5)).toBe("0:05");
    expect(formatTimestamp(75)).toBe("1:15");
    expect(formatTimestamp(3665)).toBe("1:01:05");

    const grouped = groupTranscriptParagraphs([
      { startSec: 0, text: "Opening sentence." },
      { startSec: 10, text: "Still opening." },
      { startSec: 50, text: "Next section starts here." },
    ]);
    expect(grouped).toEqual([
      { startSec: 0, text: "Opening sentence. Still opening." },
      { startSec: 50, text: "Next section starts here." },
    ]);
  });

  it("extracts watch HTML player metadata and extension template captures, then produces clean readable HTML", () => {
    const player = {
      videoDetails: {
        videoId: VID,
        title: "Why Cities Plant Orchards",
        author: "Urban Nature",
        shortDescription: "Exploring public fruit trees.\n\nLinks in description.",
        lengthSeconds: "620",
      },
      microformat: { playerMicroformatRenderer: { publishDate: "2026-09-10" } },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?v=" + VID, languageCode: "en" }],
        },
      },
    };
    const watchHtml = `<html><head><script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script></head><body></body></html>`;
    const parsed = parseYoutubeWatchHtml(watchHtml, VID);
    expect(parsed?.meta).toMatchObject({
      videoId: VID,
      title: "Why Cities Plant Orchards",
      channel: "Urban Nature",
      publishedAt: "2026-09-10",
      durationSeconds: 620,
    });
    expect(parsed?.captionTracks).toHaveLength(1);

    const capturePayload = {
      ...parsed!.meta,
      captions: [
        {
          startSec: 0,
          text: "Community orchards are coming back across sixty towns in the region because local volunteers maintain the trees throughout the year and share the harvest freely with neighbors, schools and food pantries across every neighborhood.",
        },
        {
          startSec: 55,
          text: "Councils spend significantly less money on mowing public parks and residents pick fresh apples, pears and plums every autumn while learning traditional pruning skills from experienced gardeners who pass down heritage varieties.",
        },
        {
          startSec: 120,
          text: "Without a watering plan for the first two dry summers young saplings struggle to establish deep roots, so most successful municipal projects pair each planting with a nearby rainwater tank and a small roster of nearby households who check the soil moisture once a week during July and August.",
        },
      ],
    };
    const extHtml = `<!DOCTYPE html><html><body><template id="${YOUTUBE_CAPTURE_ID}">${JSON.stringify(capturePayload)}</template></body></html>`;
    const fromExt = parseExtensionYoutubeCapture(extHtml, VID);
    expect(fromExt?.captions).toHaveLength(3);

    const pageHtml = youtubeVideoPage(fromExt!);
    expect(pageHtml).not.toContain("<iframe");
    expect(pageHtml).toContain(`https://youtu.be/${VID}?t=0`);
    expect(pageHtml).toContain("[0:00]");
    expect(pageHtml).toContain(`https://i.ytimg.com/vi/${VID}/hqdefault.jpg`);

    const extracted = extractArticle({
      html: pageHtml,
      url: `https://www.youtube.com/watch?v=${VID}`,
      contentSource: "client",
    });
    expect(extracted).toMatchObject({
      title: "Why Cities Plant Orchards",
      siteName: "YouTube",
      author: "Urban Nature",
      previewOnly: false,
    });
    expect(extracted.textContent).toContain("Community orchards are coming back");
    expect(extracted.contentHtml).not.toContain("<iframe");
  });

  it("ignores blocked empty player responses and parses oEmbed and Gemini transcripts", () => {
    // Datacenter LOGIN_REQUIRED responses carry no videoDetails or captionTracks.
    expect(
      parseYoutubePlayerResponse({ playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm" } }, VID),
    ).toBeNull();

    expect(youtubeOembedUrl(VID)).toBe(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${VID}`)}&format=json`,
    );
    const oembed = parseYoutubeOembed(
      { title: "Orchard Talk", author_name: "Urban Nature", thumbnail_url: "https://i.ytimg.com/vi/custom.jpg" },
      VID,
    );
    expect(oembed).toMatchObject({
      videoId: VID,
      title: "Orchard Talk",
      channel: "Urban Nature",
      thumbnailUrl: "https://i.ytimg.com/vi/custom.jpg",
    });
    expect(parseYoutubeOembed({}, VID)).toBeNull();

    const merged = mergeYoutubeMeta(
      {
        videoId: VID,
        title: null,
        channel: null,
        description: "Full notes",
        publishedAt: "2026-09-10",
        durationSeconds: 300,
        language: null,
        thumbnailUrl: "",
      },
      oembed,
    );
    expect(merged).toMatchObject({
      title: "Orchard Talk",
      channel: "Urban Nature",
      description: "Full notes",
      durationSeconds: 300,
      thumbnailUrl: "https://i.ytimg.com/vi/custom.jpg",
    });

    expect(
      parseGeminiYoutubeTranscript({
        language: "en",
        segments: [
          { startSec: 12, text: "First paragraph." },
          { startSec: -1, text: "Invalid timestamp" },
          { startSec: 58.9, text: "Second   paragraph." },
        ],
      }),
    ).toEqual({
      language: "en",
      captions: [
        { startSec: 12, text: "First paragraph." },
        { startSec: 58, text: "Second paragraph." },
      ],
    });
  });
});
