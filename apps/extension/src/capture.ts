/**
 * Runs inside the page (chrome.scripting.executeScript), so it must not use
 * anything from outside its own body. Returns the page as the reader sees it
 * now, without scripts, styles and noscript blocks. On YouTube video pages it
 * also captures metadata and captions from the browser's own session so the
 * server never hits YouTube's cloud IP rate limits.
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
            // ignore
          }
        }
        return null;
      };

      let player: Record<string, unknown> | null = null;
      for (const script of Array.from(document.querySelectorAll("script"))) {
        const text = script.textContent ?? "";
        if (text.includes("ytInitialPlayerResponse")) {
          player = findPlayerInText(text);
          if (player) break;
        }
      }
      if (!player) {
        const resp = await fetch(document.URL, { credentials: "include" });
        if (resp.ok) player = findPlayerInText(await resp.text());
      }

      if (player) {
        const details = (player.videoDetails ?? {}) as Record<string, unknown>;
        const micro = ((player.microformat as Record<string, unknown> | undefined)?.playerMicroformatRenderer ?? {}) as Record<string, unknown>;
        const rawTracks = (
          (player.captions as Record<string, unknown> | undefined)?.playerCaptionsTracklistRenderer as Record<string, unknown> | undefined
        )?.captionTracks as Array<{ baseUrl?: string; languageCode?: string; kind?: string }> | undefined;

        const tracks = Array.isArray(rawTracks) ? rawTracks.filter((t) => typeof t?.baseUrl === "string") : [];
        const picked = tracks.find((t) => t.kind !== "asr") ?? tracks[0];

        const captions: Array<{ startSec: number; text: string }> = [];
        if (picked?.baseUrl) {
          const captionUrl = new URL(picked.baseUrl);
          captionUrl.searchParams.set("fmt", "json3");
          const capResp = await fetch(captionUrl.toString(), { credentials: "include" });
          if (capResp.ok) {
            const data = (await capResp.json()) as { events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }> };
            for (const ev of data.events ?? []) {
              if (typeof ev.tStartMs !== "number" || !Array.isArray(ev.segs)) continue;
              const text = ev.segs
                .map((seg) => (typeof seg?.utf8 === "string" ? seg.utf8 : ""))
                .join("")
                .replace(/\s+/g, " ")
                .trim();
              if (text) captions.push({ startSec: Math.max(0, Math.floor(ev.tStartMs / 1000)), text });
            }
          }
        }

        const lenRaw = typeof details.lengthSeconds === "string" ? Number.parseInt(details.lengthSeconds, 10) : Number.NaN;
        const payload = {
          videoId,
          title: typeof details.title === "string" ? details.title : document.title,
          channel: typeof details.author === "string" ? details.author : typeof micro.ownerChannelName === "string" ? micro.ownerChannelName : null,
          description: typeof details.shortDescription === "string" ? details.shortDescription : null,
          publishedAt: typeof micro.publishDate === "string" ? micro.publishDate : typeof micro.uploadDate === "string" ? micro.uploadDate : null,
          durationSeconds: Number.isFinite(lenRaw) ? lenRaw : null,
          language: picked?.languageCode ?? null,
          thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          captions,
        };
        const tpl = document.createElement("template");
        tpl.id = "readsooner-youtube-data";
        tpl.content.appendChild(document.createTextNode(JSON.stringify(payload)));
        page.querySelector("body")?.appendChild(tpl);
      }
    }
  } catch {
    // Fall back to plain HTML; server-side YouTube extraction will still run.
  }

  return { url: document.URL, title: document.title, html: `<!DOCTYPE html>\n${page.outerHTML}` };
}
