/**
 * Runs inside the page (chrome.scripting.executeScript), so it must not use
 * anything from outside its own body. Returns the page as the reader sees it
 * now, without scripts, styles and noscript blocks. On YouTube video pages it
 * captures metadata and captions from the browser's own session using layered
 * strategies (open transcript DOM, InnerTube get_transcript, InnerTube Android
 * player, timedtext track, and native "Show transcript" button fallback) and
 * returns a compact HTML payload so YouTube's multi-megabyte shell never trips
 * request size limits.
 */
export async function capturePage(): Promise<{ url: string; title: string; html: string }> {
  const page = document.documentElement.cloneNode(true) as HTMLElement;
  page.querySelectorAll("script, style, noscript").forEach((element) => element.remove());

  try {
    const parsed = new URL(document.URL);
    const host = parsed.hostname.toLowerCase();
    const isYoutube = host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com";
    let videoId: string | null = null;
    if (isYoutube) {
      if (parsed.pathname === "/watch") videoId = parsed.searchParams.get("v");
      else {
        const match = /^\/(?:shorts|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(parsed.pathname);
        if (match) videoId = match[1]!;
      }
      if (videoId && !/^[A-Za-z0-9_-]{11}$/.test(videoId)) videoId = null;
    }

    if (videoId) {
      type Cue = { startSec: number; text: string };
      type Track = { baseUrl?: string; languageCode?: string; kind?: string };

      const sliceJson = (src: string, start: number): string | null => {
        if (src[start] !== "{") return null;
        let depth = 0;
        let inStr = false;
        let esc = false;
        for (let i = start; i < src.length; i++) {
          const ch = src[i]!;
          if (inStr) {
            if (esc) esc = false;
            else if (ch === "\\") esc = true;
            else if (ch === '"') inStr = false;
            continue;
          }
          if (ch === '"') inStr = true;
          else if (ch === "{") depth++;
          else if (ch === "}") {
            depth--;
            if (depth === 0) return src.slice(start, i + 1);
          }
        }
        return null;
      };

      const findPlayerInText = (text: string): Record<string, unknown> | null => {
        for (const marker of ["var ytInitialPlayerResponse = ", "ytInitialPlayerResponse = "]) {
          const idx = text.indexOf(marker);
          if (idx === -1) continue;
          const brace = text.indexOf("{", idx + marker.length);
          if (brace === -1) continue;
          const raw = sliceJson(text, brace);
          if (!raw) continue;
          try {
            const obj = JSON.parse(raw) as Record<string, unknown>;
            const details = obj?.videoDetails as { videoId?: unknown } | undefined;
            if (details?.videoId === videoId) return obj;
          } catch {
            // ignore malformed block
          }
        }
        return null;
      };

      const findTranscriptParams = (text: string): string | null => {
        const marker = '"getTranscriptEndpoint"';
        let from = 0;
        while (from < text.length) {
          const idx = text.indexOf(marker, from);
          if (idx === -1) return null;
          const brace = text.indexOf("{", idx + marker.length);
          if (brace === -1) return null;
          const raw = sliceJson(text, brace);
          if (raw) {
            try {
              const obj = JSON.parse(raw) as { params?: unknown };
              if (typeof obj.params === "string" && obj.params) return obj.params;
            } catch {
              // continue searching
            }
          }
          from = idx + marker.length;
        }
        return null;
      };

      const parseTimestamp = (raw: string): number => {
        const parts = raw
          .trim()
          .split(":")
          .map((part) => Number.parseInt(part, 10));
        if (parts.length === 0 || parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
        if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
        if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
        return parts[0] ?? 0;
      };

      const readDomTranscript = (): Cue[] => {
        const panels = Array.from(document.querySelectorAll("ytd-engagement-panel-section-list-renderer"));
        let root: ParentNode = document;
        if (panels.length > 0) {
          const expanded = panels.find(
            (panel) =>
              panel.getAttribute("visibility") === "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED" &&
              (panel.querySelector("ytd-transcript-segment-renderer, transcript-segment-view-model") !== null ||
                (panel.getAttribute("target-id") ?? "").includes("transcript")),
          );
          if (!expanded) return [];
          root = expanded;
        }

        const out: Cue[] = [];
        const classic = Array.from(root.querySelectorAll("ytd-transcript-segment-renderer"));
        for (const seg of classic) {
          const ts = seg.querySelector(".segment-timestamp")?.textContent ?? "";
          const text = (seg.querySelector(".segment-text")?.textContent ?? "").replace(/\s+/g, " ").trim();
          if (text) out.push({ startSec: parseTimestamp(ts), text });
        }
        if (out.length > 0) return out;

        const modern = Array.from(root.querySelectorAll("transcript-segment-view-model"));
        for (const seg of modern) {
          const tsEl = seg.querySelector(".ytwTranscriptSegmentViewModelTimestamp, [class*='Timestamp']");
          const ts = tsEl?.textContent ?? "";
          const textEl =
            seg.querySelector("span[role='text']") ??
            Array.from(seg.querySelectorAll(".yt-core-attributed-string")).find(
              (el) => el !== tsEl && !tsEl?.contains(el),
            );
          const text = (textEl?.textContent ?? "").replace(/\s+/g, " ").trim();
          if (text) out.push({ startSec: parseTimestamp(ts), text });
        }
        return out;
      };

      const parseGetTranscriptJson = (data: unknown): Cue[] => {
        const out: Cue[] = [];
        const stack: unknown[] = [data];
        while (stack.length > 0) {
          const node = stack.pop();
          if (!node || typeof node !== "object") continue;
          if (Array.isArray(node)) {
            for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
            continue;
          }
          const rec = node as Record<string, unknown>;
          if (rec.transcriptSegmentRenderer && typeof rec.transcriptSegmentRenderer === "object") {
            const seg = rec.transcriptSegmentRenderer as Record<string, unknown>;
            const startMs = Number(seg.startMs);
            const snippet = seg.snippet as { runs?: Array<{ text?: unknown }>; simpleText?: unknown } | undefined;
            const rawText = Array.isArray(snippet?.runs)
              ? snippet.runs.map((r) => (typeof r?.text === "string" ? r.text : "")).join("")
              : typeof snippet?.simpleText === "string"
                ? snippet.simpleText
                : "";
            const text = rawText.replace(/\s+/g, " ").trim();
            if (text) {
              const startSec = Number.isFinite(startMs) && startMs >= 0 ? Math.floor(startMs / 1000) : 0;
              out.push({ startSec, text });
            }
            continue;
          }
          if (rec.transcriptSegmentViewModel && typeof rec.transcriptSegmentViewModel === "object") {
            const seg = rec.transcriptSegmentViewModel as Record<string, unknown>;
            const snippet = seg.snippet as { content?: unknown; runs?: Array<{ text?: unknown }> } | undefined;
            const rawText =
              typeof snippet?.content === "string"
                ? snippet.content
                : Array.isArray(snippet?.runs)
                  ? snippet.runs.map((r) => (typeof r?.text === "string" ? r.text : "")).join("")
                  : "";
            const text = rawText.replace(/\s+/g, " ").trim();
            if (text) {
              const startMs = Number(seg.startMs);
              const tsRaw =
                typeof seg.formattedStartOffset === "string"
                  ? seg.formattedStartOffset
                  : typeof seg.timestampText === "string"
                    ? seg.timestampText
                    : "";
              const startSec =
                Number.isFinite(startMs) && startMs >= 0 ? Math.floor(startMs / 1000) : parseTimestamp(tsRaw);
              out.push({ startSec, text });
            }
            continue;
          }
          const values = Object.values(rec);
          for (let i = values.length - 1; i >= 0; i--) stack.push(values[i]);
        }
        return out;
      };

      const parseTimedtextBody = (raw: string): Cue[] => {
        const trimmed = raw.trim();
        if (!trimmed) return [];
        if (trimmed.startsWith("{")) {
          try {
            const data = JSON.parse(trimmed) as { events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }> };
            const out: Cue[] = [];
            for (const ev of data.events ?? []) {
              if (typeof ev.tStartMs !== "number" || !Array.isArray(ev.segs)) continue;
              const text = ev.segs
                .map((seg) => (typeof seg?.utf8 === "string" ? seg.utf8 : ""))
                .join("")
                .replace(/\s+/g, " ")
                .trim();
              if (text) out.push({ startSec: Math.max(0, Math.floor(ev.tStartMs / 1000)), text });
            }
            return out;
          } catch {
            return [];
          }
        }
        if (trimmed.startsWith("<")) {
          try {
            const doc = new DOMParser().parseFromString(trimmed, "text/xml");
            const out: Cue[] = [];
            for (const node of Array.from(doc.querySelectorAll("text, p"))) {
              const rawStart = node.getAttribute("start") ?? node.getAttribute("t");
              if (!rawStart) continue;
              const num = Number.parseFloat(rawStart);
              if (!Number.isFinite(num) || num < 0) continue;
              const startSec =
                node.hasAttribute("t") && !node.hasAttribute("start") ? Math.floor(num / 1000) : Math.floor(num);
              const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
              if (text) out.push({ startSec, text });
            }
            return out;
          } catch {
            return [];
          }
        }
        return [];
      };

      const pickTrack = (sourcePlayer: Record<string, unknown> | null): Track | null => {
        const rawTracks = (
          (sourcePlayer?.captions as Record<string, unknown> | undefined)?.playerCaptionsTracklistRenderer as
            | Record<string, unknown>
            | undefined
        )?.captionTracks as Track[] | undefined;
        const tracks = Array.isArray(rawTracks) ? rawTracks.filter((t) => typeof t?.baseUrl === "string") : [];
        if (tracks.length === 0) return null;
        const asrLang = tracks.find((t) => t.kind === "asr" && typeof t.languageCode === "string")?.languageCode;
        const manual = tracks.filter((t) => t.kind !== "asr");
        if (asrLang) {
          const matchingManual = manual.find((t) => t.languageCode === asrLang);
          if (matchingManual) return matchingManual;
        }
        return manual[0] ?? tracks[0] ?? null;
      };

      const fetchTrackCaptions = async (baseUrl: string): Promise<Cue[]> => {
        try {
          const jsonUrl = new URL(baseUrl, parsed.origin);
          jsonUrl.searchParams.set("fmt", "json3");
          const resp = await fetch(jsonUrl.toString(), { credentials: "include" });
          if (resp.ok) {
            const cues = parseTimedtextBody(await resp.text());
            if (cues.length > 0) return cues;
          }
        } catch {
          // try raw track URL below
        }
        try {
          const resp = await fetch(new URL(baseUrl, parsed.origin).toString(), { credentials: "include" });
          if (resp.ok) return parseTimedtextBody(await resp.text());
        } catch {
          // ignore
        }
        return [];
      };

      // Gather script text from the live document; after YouTube SPA navigation
      // the <script> tags still hold the previous video, so fetch the watch page
      // whenever ytInitialPlayerResponse doesn't match the current videoId.
      const scriptTexts = Array.from(document.querySelectorAll("script")).map((s) => s.textContent ?? "");
      let player: Record<string, unknown> | null = null;
      for (const text of scriptTexts) {
        if (text.includes("ytInitialPlayerResponse")) {
          player = findPlayerInText(text);
          if (player) break;
        }
      }

      let sourceText = player ? scriptTexts.join("\n") : "";
      if (!player) {
        try {
          const watchUrl = `${parsed.origin}/watch?v=${videoId}`;
          const resp = await fetch(watchUrl, { credentials: "include" });
          if (resp.ok) {
            sourceText = await resp.text();
            player = findPlayerInText(sourceText);
          }
        } catch {
          // continue with remaining strategies
        }
      }

      const configSource = `${sourceText}\n${scriptTexts.join("\n")}`;
      const apiKey = /"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/.exec(configSource)?.[1] ?? null;
      const clientVersion =
        /"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/.exec(configSource)?.[1] ?? "2.20260101.00.00";
      const transcriptParams = sourceText ? findTranscriptParams(sourceText) : null;

      let captions: Cue[] = [];
      let language: string | null = null;

      // Strategy 1: Transcript panel already open in the DOM (instant, 0 network).
      try {
        captions = readDomTranscript();
      } catch {
        // ignore
      }

      // Strategy 2: Same-origin InnerTube get_transcript (what YouTube's own
      // "Show transcript" button calls; does not require a timedtext PO token).
      if (captions.length === 0 && transcriptParams) {
        try {
          const endpoint = apiKey
            ? `${parsed.origin}/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
            : `${parsed.origin}/youtubei/v1/get_transcript?prettyPrint=false`;
          const resp = await fetch(endpoint, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              context: { client: { clientName: "WEB", clientVersion } },
              params: transcriptParams,
            }),
          });
          if (resp.ok) {
            const raw = (await resp.text()).trim();
            if (raw.startsWith("{")) captions = parseGetTranscriptJson(JSON.parse(raw));
          }
        } catch {
          // continue to next strategy
        }
      }

      // Strategy 3: InnerTube ANDROID client player -> timedtext track.
      if (captions.length === 0) {
        try {
          const endpoint = apiKey
            ? `${parsed.origin}/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
            : `${parsed.origin}/youtubei/v1/player?prettyPrint=false`;
          const resp = await fetch(endpoint, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              context: {
                client: {
                  clientName: "ANDROID",
                  clientVersion: "20.10.38",
                  hl: navigator.language || "en",
                },
              },
              videoId,
            }),
          });
          if (resp.ok) {
            const raw = (await resp.text()).trim();
            if (raw.startsWith("{")) {
              const androidPlayer = JSON.parse(raw) as Record<string, unknown>;
              if (!player) player = androidPlayer;
              const picked = pickTrack(androidPlayer);
              if (picked?.baseUrl) {
                language = picked.languageCode ?? language;
                captions = await fetchTrackCaptions(picked.baseUrl);
              }
            }
          }
        } catch {
          // continue to next strategy
        }
      }

      // Strategy 4: Web ytInitialPlayerResponse caption track directly.
      const webPicked = pickTrack(player);
      if (webPicked?.languageCode && !language) language = webPicked.languageCode;
      if (captions.length === 0 && webPicked?.baseUrl) {
        captions = await fetchTrackCaptions(webPicked.baseUrl);
      }

      // Strategy 5: Click YouTube's native "Show transcript" button so the
      // player fetches the transcript with its own session/PO tokens, then read
      // the rendered segments and restore the panel state.
      if (captions.length === 0) {
        const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
        const findTranscriptButton = (): HTMLElement | null =>
          document.querySelector<HTMLElement>(
            "ytd-video-description-transcript-section-renderer button, ytd-video-description-transcript-section-renderer ytd-button-renderer button",
          );
        let expandedDescription = false;
        let openedPanel = false;
        try {
          let btn = findTranscriptButton();
          if (!btn) {
            const expandBtn = document.querySelector<HTMLElement>(
              "ytd-watch-metadata #expand, #description-inline-expander #expand",
            );
            if (expandBtn) {
              expandBtn.click();
              expandedDescription = true;
              await sleep(250);
              btn = findTranscriptButton();
            }
          }
          if (btn) {
            btn.click();
            openedPanel = true;
            for (let attempt = 0; attempt < 20; attempt++) {
              await sleep(150);
              const domCaptions = readDomTranscript();
              if (domCaptions.length > 0) {
                captions = domCaptions;
                break;
              }
            }
          }
        } catch {
          // ignore UI fallback failure
        } finally {
          if (openedPanel) {
            const closeBtn = document.querySelector<HTMLElement>(
              'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"] #visibility-button button, ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-transcript"] #visibility-button button',
            );
            closeBtn?.click();
          }
          if (expandedDescription) {
            const collapseBtn = document.querySelector<HTMLElement>(
              "ytd-watch-metadata #collapse, #description-inline-expander #collapse",
            );
            collapseBtn?.click();
          }
        }
      }

      if (player || captions.length > 0) {
        const details = ((player?.videoDetails ?? {}) as Record<string, unknown>);
        const micro = (((player?.microformat as Record<string, unknown> | undefined)?.playerMicroformatRenderer ?? {}) as Record<
          string,
          unknown
        >);
        const domTitle =
          document.querySelector("h1.ytd-watch-metadata yt-formatted-string, h1.title")?.textContent?.trim() ?? "";
        const fallbackTitle = domTitle || document.title.replace(/\s*-\s*YouTube$/, "").trim() || document.title;
        const domChannel = document.querySelector("ytd-channel-name a")?.textContent?.trim() || null;
        const lenRaw =
          typeof details.lengthSeconds === "string"
            ? Number.parseInt(details.lengthSeconds, 10)
            : typeof details.lengthSeconds === "number"
              ? details.lengthSeconds
              : Number.NaN;
        const title = typeof details.title === "string" && details.title.trim() ? details.title.trim() : fallbackTitle;
        const payload = {
          videoId,
          title,
          channel:
            typeof details.author === "string"
              ? details.author
              : typeof micro.ownerChannelName === "string"
                ? micro.ownerChannelName
                : domChannel,
          description: typeof details.shortDescription === "string" ? details.shortDescription : null,
          publishedAt:
            typeof micro.publishDate === "string"
              ? micro.publishDate
              : typeof micro.uploadDate === "string"
                ? micro.uploadDate
                : null,
          durationSeconds: Number.isFinite(lenRaw) && lenRaw >= 0 ? lenRaw : null,
          language: language ?? (document.documentElement.lang || null),
          thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          captions,
        };
        const esc = (s: string) =>
          s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
        const canonical = `https://www.youtube.com/watch?v=${videoId}`;
        const compactHtml =
          `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>` +
          `<link rel="canonical" href="${canonical}"></head>` +
          `<body><template id="readsooner-youtube-data">${esc(JSON.stringify(payload))}</template></body></html>`;
        return { url: document.URL, title: title || document.title, html: compactHtml };
      }
    }
  } catch {
    // Fall back to plain HTML; server-side YouTube extraction will still run.
  }

  return { url: document.URL, title: document.title, html: `<!DOCTYPE html>\n${page.outerHTML}` };
}
