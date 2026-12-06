import { createHash } from "node:crypto";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { downloadUserAgent } from "@/config/app";
import { envInt, isEmailAdmin } from "@/config/env";
import { isSummaryModel, type SummaryModel } from "@/config/models";
import type { Db } from "@/db";
import { articleUrls, articles, summaries, tags, users, type Article, type ContentSource, type Job } from "@/db/schema";
import { englishText } from "@/i18n/stored-message";
import { errorMessage } from "@/lib/error-message";
import { extractArticle, PageTooLargeError, type ExtractedArticle, type ExtractInput } from "@/lib/extract/extract";
import { previewIsSummarizable, previewKindOfReason, type PreviewKind } from "@/lib/extract/paywall";
import { msnArticlePage, msnArticleRef, msnContentUrl } from "@/lib/extract/msn";
import {
  canonicalYoutubeUrl,
  mergeYoutubeMeta,
  parseExtensionYoutubeCapture,
  parseYoutubeCaptionsJson3,
  parseYoutubeCaptionsXml,
  parseYoutubeOembed,
  parseYoutubePlayerResponse,
  parseYoutubeWatchHtml,
  pickCaptionTrack,
  youtubeOembedUrl,
  youtubeThumbnailUrl,
  youtubeVideoId,
  youtubeVideoPage,
  type YoutubeVideoData,
  type YoutubeVideoMeta,
} from "@/lib/extract/youtube";
import { decodeHtml, isHtmlContentType } from "@/lib/net/decode";
import { FetchError, safeFetch, type SafeFetchResponse } from "@/lib/net/safe-fetch";
import { refreshSearchVector } from "@/lib/search-index";
import { getSettings, modelsForNewSave } from "@/lib/settings";
import { YOUTUBE_TRANSCRIBE_MODEL, transcribeYoutubeWithGemini } from "@/lib/summarize/gemini";
import { SummaryError, summarizeArticle } from "@/lib/summarize/summarize";
import { SUMMARY_TAG_LIMIT } from "@/lib/summarize/prompt";
import { trustedCanonicalUrl, normalizeUrl } from "@/lib/urls";
import { retranslate } from "@/lib/translations";
import { recordUsage } from "@/lib/usage";
import { getAllowance } from "@/lib/allowance";
import { rememberUrls } from "@/lib/save";
import { JobError, type JobFailure } from "./errors";
import { enqueueJob, hasQueuedJob } from "./queue";

/** Below this, there is not enough text for a useful summary. */
export const MIN_SUMMARY_WORDS = 40;

async function loadArticle(db: Db, job: Job): Promise<Article | undefined> {
  if (!job.articleId) return undefined;
  const [article] = await db
    .select()
    .from(articles)
    .where(and(eq(articles.id, job.articleId), eq(articles.userId, job.userId)))
    .limit(1);
  return article;
}

/**
 * Marks a summary as wanted and queues it, unless a run is already waiting.
 * Both happen together, so a summary is never left "pending" with no job.
 */
export async function requestSummary(
  db: Db,
  { userId, articleId, model }: { userId: string; articleId: string; model: SummaryModel },
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(summaries)
      .values({ userId, articleId, model, status: "pending" })
      .onConflictDoUpdate({
        target: [summaries.articleId, summaries.model],
        set: { status: "pending", error: null, errorMessage: null, stopReason: null },
      });
    if (!(await hasQueuedJob(tx, articleId, "summarize", { model }))) {
      await enqueueJob(tx, { userId, articleId, type: "summarize", payload: { model } });
    }
  });
}

/** extractArticle, with a page too large to parse failing the job for good. */
function extract(input: ExtractInput): ExtractedArticle {
  try {
    return extractArticle(input);
  } catch (error) {
    if (error instanceof PageTooLargeError) throw new JobError(error.storedMessage, false);
    throw error;
  }
}

function fetchOptions(accept?: string) {
  return {
    userAgent: downloadUserAgent(),
    timeoutMs: envInt("FETCH_TIMEOUT_MS", 15_000),
    maxBytes: envInt("FETCH_MAX_BYTES", 10 * 1024 * 1024),
    accept,
  };
}

/** A server that is down or busy now may answer later. */
function throwIfUnavailable(status: number): void {
  if (status === 408 || status === 429 || status >= 500) {
    throw new JobError(errorMessage("download.unavailable", { status: String(status) }), true);
  }
}

async function download(url: string): Promise<SafeFetchResponse> {
  let response: SafeFetchResponse;
  try {
    response = await safeFetch(url, fetchOptions());
  } catch (error) {
    if (error instanceof FetchError) throw new JobError(error.storedMessage, error.retryable);
    throw error;
  }
  const { status } = response;
  const values = { status: String(status) };
  if (status === 404 || status === 410) {
    throw new JobError(errorMessage("download.notFound", values), false);
  }
  throwIfUnavailable(status);
  // 401, 402 and 403 are kept: extraction flags them as "Preview only".
  if (status >= 400 && ![401, 402, 403].includes(status)) {
    throw new JobError(errorMessage("download.refused", values), false);
  }
  if (!isHtmlContentType(response.contentType)) {
    const type = response.contentType.split(";")[0]?.trim() ?? "";
    throw new JobError(errorMessage("download.notWebPage", { type }), false);
  }
  return response;
}

/**
 * An MSN article as a page, made from what MSN's content service returns
 * (see msn.ts), or null to read the page itself as any other: the address
 * isn't an MSN article's, or the service has no article for it to give.
 */
async function msnPage(url: string): Promise<string | null> {
  const ref = msnArticleRef(url);
  if (!ref) return null;
  let response: SafeFetchResponse;
  try {
    response = await safeFetch(msnContentUrl(ref), fetchOptions("application/json"));
  } catch (error) {
    if (error instanceof FetchError && error.retryable) throw new JobError(error.storedMessage, true);
    if (error instanceof FetchError) return null;
    throw error;
  }
  throwIfUnavailable(response.status);
  if (response.status !== 200) return null;
  try {
    return msnArticlePage(JSON.parse(response.body.toString("utf-8")));
  } catch {
    return null; // not JSON
  }
}

function parseCaptionResponseBody(raw: string): YoutubeVideoData["captions"] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) {
    try {
      return parseYoutubeCaptionsJson3(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }
  if (trimmed.startsWith("<")) return parseYoutubeCaptionsXml(trimmed);
  return [];
}

async function fetchYoutubeCaptions(baseUrl: string, userAgent?: string): Promise<YoutubeVideoData["captions"]> {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return [];
  }
  const opts = {
    ...fetchOptions("application/json, text/xml, */*"),
    ...(userAgent ? { userAgent } : {}),
  };
  const jsonUrl = new URL(parsed.toString());
  jsonUrl.searchParams.set("fmt", "json3");
  for (const candidate of [jsonUrl.toString(), parsed.toString()]) {
    try {
      const response = await safeFetch(candidate, opts);
      if (response.status !== 200) continue;
      const cues = parseCaptionResponseBody(response.body.toString("utf-8"));
      if (cues.length > 0) return cues;
    } catch {
      // try next format
    }
  }
  return [];
}

const YOUTUBE_ANDROID_UA = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip";

async function youtubeAndroidPlayerData(videoId: string): Promise<YoutubeVideoData | null> {
  let response: SafeFetchResponse;
  try {
    response = await safeFetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      ...fetchOptions("application/json"),
      userAgent: YOUTUBE_ANDROID_UA,
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({
        context: {
          client: {
            clientName: "ANDROID",
            clientVersion: "20.10.38",
            hl: "en",
          },
        },
        videoId,
      }),
    });
  } catch {
    return null;
  }
  if (response.status !== 200) return null;
  let player: unknown;
  try {
    player = JSON.parse(response.body.toString("utf-8"));
  } catch {
    return null;
  }
  if (!player || typeof player !== "object" || Array.isArray(player)) return null;
  const parsed = parseYoutubePlayerResponse(player as Record<string, unknown>, videoId);
  if (!parsed) return null;
  const track = pickCaptionTrack(parsed.captionTracks);
  const captions = track ? await fetchYoutubeCaptions(track.baseUrl, YOUTUBE_ANDROID_UA) : [];
  return {
    ...parsed.meta,
    language: track?.languageCode ?? parsed.meta.language,
    captions,
  };
}

/** Maximum video length (seconds) eligible for Gemini AUDIO fallback when no captions exist. */
const YOUTUBE_AUDIO_FALLBACK_MAX_SECONDS = 20 * 60;

async function youtubeOembedMeta(videoId: string): Promise<YoutubeVideoMeta | null> {
  try {
    const response = await safeFetch(youtubeOembedUrl(videoId), fetchOptions("application/json"));
    if (response.status !== 200) return null;
    return parseYoutubeOembed(JSON.parse(response.body.toString("utf-8")), videoId);
  } catch {
    return null;
  }
}

/**
 * Fetches a YouTube video's metadata and captions on the server for URL-only
 * saves (or when the extension couldn't capture captions). Tries InnerTube's
 * Android player first (whose caption URLs don't require a web PO token), then
 * the watch HTML, and fills missing title/channel metadata from oEmbed (which
 * works even when datacenter IPs are blocked on the player/watch endpoints).
 */
async function youtubeServerData(videoId: string): Promise<YoutubeVideoData | null> {
  const fromAndroid = await youtubeAndroidPlayerData(videoId);
  if (fromAndroid && fromAndroid.captions.length > 0) return fromAndroid;

  let fromWatch: YoutubeVideoData | null = null;
  try {
    const response = await download(canonicalYoutubeUrl(videoId));
    const html = decodeHtml(response.body, response.contentType);
    const parsed = parseYoutubeWatchHtml(html, videoId);
    if (parsed) {
      const track = pickCaptionTrack(parsed.captionTracks);
      const captions = track ? await fetchYoutubeCaptions(track.baseUrl) : [];
      fromWatch = {
        ...parsed.meta,
        language: track?.languageCode ?? parsed.meta.language,
        captions,
      };
    }
  } catch {
    // keep Android metadata if watch page failed
  }

  let meta = mergeYoutubeMeta(fromWatch, fromAndroid);
  if (!meta?.title || !meta.channel) {
    const oembed = await youtubeOembedMeta(videoId);
    meta = mergeYoutubeMeta(meta, oembed);
  }
  const captions = fromWatch?.captions.length ? fromWatch.captions : (fromAndroid?.captions ?? []);
  if (!meta && captions.length === 0) return null;
  return {
    ...(meta ?? {
      videoId,
      title: null,
      channel: null,
      description: null,
      publishedAt: null,
      durationSeconds: null,
      language: null,
      thumbnailUrl: youtubeThumbnailUrl(videoId),
    }),
    captions,
  };
}

/** The addresses the page itself names: its trusted canonical URL, and for our own downloads where redirects ended (link shorteners). */
function pageKeys(article: Article, pageUrl: string, canonicalHref: string | null): string[] {
  const canonical = trustedCanonicalUrl(pageUrl, canonicalHref);
  const landed = pageUrl !== article.url ? normalizeUrl(pageUrl) : null;
  return [canonical, landed].filter((key): key is string => key !== null);
}

/**
 * The duplicate key after processing: the first of the page's own addresses,
 * left unchanged if another saved article already has it.
 */
async function bestNormalizedUrl(db: Db, article: Article, keys: string[]) {
  const candidate = keys[0];
  if (!candidate || candidate === article.normalizedUrl) return article.normalizedUrl;
  const [clash] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.userId, article.userId), eq(articles.normalizedUrl, candidate), ne(articles.id, article.id)))
    .limit(1);
  const [remembered] = await db
    .select({ articleId: articleUrls.articleId })
    .from(articleUrls)
    .where(and(eq(articleUrls.userId, article.userId), eq(articleUrls.normalizedUrl, candidate), ne(articleUrls.articleId, article.id)))
    .limit(1);
  return clash || remembered ? article.normalizedUrl : candidate;
}

/**
 * How good a copy is: a complete one beats any preview, and a preview that
 * gets summarized (a teaser or a subscriber-only page's free part) beats one
 * that doesn't (a login page, no article, too short).
 */
function copyRank(previewOnly: boolean, kind: PreviewKind | null, wordCount: number): number {
  if (!previewOnly) return 2;
  return previewIsSummarizable(kind) && wordCount >= MIN_SUMMARY_WORDS ? 1 : 0;
}

/**
 * True when the stored copy is at least as good as the new one, so the new
 * one is thrown away: it ranks lower, or is a preview of the same rank and no
 * longer. Saving a preview again then changes nothing, and asks for no
 * summary, unless the page now gives more.
 */
function keepsStoredCopy(article: Article, extracted: ExtractedArticle): boolean {
  if (!article.contentHtml) return false;
  const stored = copyRank(article.previewOnly, previewKindOfReason(article.previewReasonMessage?.key), article.wordCount ?? 0);
  const fresh = copyRank(extracted.previewOnly, extracted.previewKind, extracted.wordCount);
  return fresh < stored || (fresh === stored && extracted.previewOnly && extracted.wordCount <= (article.wordCount ?? 0));
}

/** Download (if needed), extract, store, then queue the summaries. */
export async function processArticle(db: Db, job: Job): Promise<void> {
  const article = await loadArticle(db, job);
  if (!article) return; // deleted since it was queued
  const submitted = article.submittedHtml;
  // Another job may already have done the work.
  if (!submitted && article.status === "ready" && article.contentHtml && !article.previewOnly) return;

  await db.update(articles).set({ status: "processing" }).where(eq(articles.id, article.id));

  let extracted: ExtractedArticle;
  let contentSource: ContentSource;
  let pageUrl = article.url;
  // MSN's article is never in its page, not even in the browser's copy.
  const msn = await msnPage(article.url);
  const ytId = msn ? null : youtubeVideoId(article.url);
  if (msn) {
    contentSource = "server";
    extracted = extract({
      html: msn,
      url: article.url,
      contentSource,
      httpStatus: 200,
      fallbackTitle: article.submittedTitle,
    });
  } else if (ytId) {
    const fromExtension = submitted ? parseExtensionYoutubeCapture(submitted, ytId) : null;
    const serverData =
      fromExtension && fromExtension.captions.length > 0 ? null : await youtubeServerData(ytId).catch(() => null);
    let ytData: YoutubeVideoData | null =
      fromExtension && fromExtension.captions.length > 0
        ? fromExtension
        : serverData && serverData.captions.length > 0
          ? serverData
          : fromExtension || serverData
            ? {
                ...(mergeYoutubeMeta(fromExtension, serverData) ?? (fromExtension ?? serverData)!),
                captions: fromExtension?.captions.length ? fromExtension.captions : (serverData?.captions ?? []),
              }
            : null;
    // Cloud IPs (such as Vercel) are often blocked by YouTube's timedtext and
    // player endpoints. When direct fetches return no captions, fall back to
    // Gemini's native YouTube URL support (using the low-cost TRANSCRIPT layer).
    if (!ytData || ytData.captions.length === 0) {
      const allowance = await getAllowance(db, article.userId);
      if (!allowance.reached) {
        const allowAudioFallback =
          ytData?.durationSeconds != null && ytData.durationSeconds <= YOUTUBE_AUDIO_FALLBACK_MAX_SECONDS;
        const fromGemini = await transcribeYoutubeWithGemini({
          videoUrl: canonicalYoutubeUrl(ytId),
          allowAudioFallback,
          onAnswer: (usage) =>
            recordUsage(
              db,
              {
                userId: article.userId,
                articleId: article.id,
                summaryId: null,
                kind: "transcription",
                model: YOUTUBE_TRANSCRIBE_MODEL,
              },
              usage,
            ),
        });
        if (fromGemini && fromGemini.captions.length > 0) {
          ytData = {
            ...(ytData ?? {
              videoId: ytId,
              title: null,
              channel: null,
              description: null,
              publishedAt: null,
              durationSeconds: null,
              language: null,
              thumbnailUrl: youtubeThumbnailUrl(ytId),
            }),
            language: fromGemini.language ?? ytData?.language ?? null,
            captions: fromGemini.captions,
          };
        }
      }
    }
    if (ytData) {
      contentSource = fromExtension && ytData === fromExtension ? "client" : "server";
      pageUrl = canonicalYoutubeUrl(ytId);
      extracted = extract({
        html: youtubeVideoPage(ytData),
        url: pageUrl,
        contentSource,
        httpStatus: 200,
        fallbackTitle: article.submittedTitle,
      });
      if (ytData.captions.length === 0) {
        extracted = {
          ...extracted,
          previewOnly: true,
          previewKind: "teaser",
          previewReason: errorMessage("preview.youtubeNoCaptions"),
        };
      }
    } else if (submitted) {
      contentSource = "client";
      extracted = extract({
        html: submitted,
        url: article.url,
        contentSource,
        fallbackTitle: article.submittedTitle,
      });
    } else {
      contentSource = "server";
      const response = await download(article.url);
      pageUrl = response.url;
      extracted = extract({
        html: decodeHtml(response.body, response.contentType),
        url: response.url,
        contentSource,
        httpStatus: response.status,
        fallbackTitle: article.submittedTitle,
      });
    }
  } else if (submitted) {
    contentSource = "client";
    extracted = extract({
      html: submitted,
      url: article.url,
      contentSource,
      fallbackTitle: article.submittedTitle,
    });
  } else {
    contentSource = "server";
    const response = await download(article.url);
    pageUrl = response.url;
    extracted = extract({
      html: decodeHtml(response.body, response.contentType),
      url: response.url,
      contentSource,
      httpStatus: response.status,
      fallbackTitle: article.submittedTitle,
    });
  }

  const keepExisting = keepsStoredCopy(article, extracted);
  // A copy that is thrown away says nothing about the article's addresses,
  // and where a bot check's redirects ended is the check's address.
  const browserCheck = extracted.previewReason?.key === "preview.browserCheck";
  const keys = keepExisting || browserCheck ? [] : pageKeys(article, pageUrl, extracted.canonicalHref);
  const normalizedUrl = await bestNormalizedUrl(db, article, keys);
  const wantSummaries =
    !keepExisting && extracted.wordCount >= MIN_SUMMARY_WORDS && previewIsSummarizable(extracted.previewKind);
  const previewReason = extracted.previewReason ? await englishText(extracted.previewReason) : null;

  // The article and its summary requests are stored together: if the process
  // dies in between, the job runs again instead of leaving no summaries.
  await db.transaction(async (tx) => {
    await tx
      .update(articles)
      .set({
        status: "ready",
        error: null,
        errorMessage: null,
        normalizedUrl,
        // Cleared only if it is still the HTML processed here; a newer save
        // that arrived meanwhile keeps its HTML for its own job.
        ...(submitted
          ? {
              submittedHtml: sql`CASE WHEN md5(${articles.submittedHtml}) = ${createHash("md5").update(submitted, "utf8").digest("hex")} THEN NULL ELSE ${articles.submittedHtml} END`,
            }
          : {}),
        ...(keepExisting
          ? {}
          : {
              contentSource,
              title: extracted.title,
              author: extracted.author,
              siteName: extracted.siteName,
              publishedAt: extracted.publishedAt,
              lang: extracted.lang,
              excerpt: extracted.excerpt,
              contentHtml: extracted.contentHtml,
              textContent: extracted.textContent,
              wordCount: extracted.wordCount,
              readingMinutes: extracted.readingMinutes,
              previewOnly: extracted.previewOnly,
              previewReason,
              previewReasonMessage: extracted.previewReason,
            }),
      })
      .where(eq(articles.id, article.id));
    await rememberUrls(tx, article, [normalizedUrl, article.normalizedUrl, ...keys]);
    await refreshSearchVector(tx, article.id);

    // A login page or an empty page has nothing worth summarizing.
    if (!wantSummaries) return;

    // New content: an admin's save runs the models for a new save, plus any
    // model that already summarized an earlier (preview) copy. Anyone else's
    // runs only the summary they are shown, so comparing models stays an
    // admin's cost.
    const settings = await getSettings(tx, job.userId);
    const [owner] = await tx.select({ email: users.email }).from(users).where(eq(users.id, job.userId)).limit(1);
    const admin = isEmailAdmin(owner?.email);
    const primary = isSummaryModel(article.summaryModel) ? article.summaryModel : settings.defaultModel;
    if (primary !== article.summaryModel) {
      await tx.update(articles).set({ summaryModel: primary }).where(eq(articles.id, article.id));
    }
    const models = new Set<SummaryModel>(admin ? modelsForNewSave(settings, true) : [primary]);
    if (admin) {
      const earlier = await tx
        .select({ model: summaries.model })
        .from(summaries)
        .where(eq(summaries.articleId, article.id));
      for (const { model } of earlier) if (isSummaryModel(model)) models.add(model);
    }
    for (const model of models) {
      await requestSummary(tx, { userId: job.userId, articleId: article.id, model });
    }
  });
}

/**
 * An article with no copy yet waits for the next try, or has failed. One that
 * already has a copy, downloaded again because it was saved again, keeps it
 * and stays readable; the failure is only the job's.
 */
export async function processArticleFailed(db: Db, job: Job, failure: JobFailure): Promise<void> {
  if (!job.articleId) return;
  const hasCopy = sql`${articles.contentHtml} IS NOT NULL`;
  await db
    .update(articles)
    .set({
      status: sql`CASE WHEN ${hasCopy} THEN 'ready' ELSE ${failure.willRetry ? "pending" : "failed"} END`,
      error: sql`CASE WHEN ${hasCopy} THEN NULL ELSE ${failure.text} END`,
      errorMessage: sql`CASE WHEN ${hasCopy} THEN NULL ELSE ${JSON.stringify(failure.message)}::jsonb END`,
    })
    .where(and(eq(articles.id, job.articleId), eq(articles.userId, job.userId)));
}

function jobModel(job: Job): SummaryModel {
  const model = job.payload.model;
  if (!isSummaryModel(model)) throw new JobError(errorMessage("summary.unknownModel", { model: String(model) }), false);
  return model;
}

/** Summarize with one model and store the result. */
export async function summarize(db: Db, job: Job): Promise<void> {
  const model = jobModel(job);
  const article = await loadArticle(db, job);
  if (!article) return;
  if (!article.textContent) throw new JobError(errorMessage("summary.noText"), false);
  // Used up: the summary waits for Retry next month. Answers already under way finish.
  if ((await getAllowance(db, job.userId)).reached) throw new JobError(errorMessage("summary.monthlyLimit"), false);

  const summaryWhere = and(eq(summaries.articleId, article.id), eq(summaries.model, model), eq(summaries.userId, job.userId));
  const [running] = await db
    .update(summaries)
    .set({ status: "running", error: null, errorMessage: null })
    .where(summaryWhere)
    .returning({ id: summaries.id });

  const existingTags = await db
    .select({ name: tags.name })
    .from(tags)
    .where(eq(tags.userId, job.userId))
    .orderBy(asc(tags.name))
    .limit(SUMMARY_TAG_LIMIT);

  let result;
  try {
    result = await summarizeArticle({
      model,
      existingTags: existingTags.map((tag) => tag.name),
      article: {
        title: article.title,
        siteName: article.siteName,
        url: article.url,
        author: article.author,
        publishedAt: article.publishedAt,
        text: article.textContent,
        previewOnly: article.previewOnly,
      },
      onAnswer: (usage) =>
        recordUsage(
          db,
          { userId: job.userId, articleId: article.id, summaryId: running?.id ?? null, kind: "summary", model },
          usage,
        ),
    });
  } catch (error) {
    if (error instanceof SummaryError) throw new JobError(error.storedMessage, error.retryable, error.stopReason);
    throw error;
  }

  const values = {
    status: "ready" as const,
    servedModel: result.servedModel,
    effort: result.effort,
    language: result.language,
    tldr: result.tldr,
    keyPoints: result.keyPoints,
    suggestedTags: result.suggestedTags,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    costUsd: result.costUsd,
    durationMs: result.durationMs,
    partial: result.partial,
    inputChars: result.inputChars,
    totalChars: result.totalChars,
    stopReason: result.stopReason,
    error: null,
    errorMessage: null,
    completedAt: new Date(),
  };
  // The new text and the requests to translate it again are stored together.
  await db.transaction(async (tx) => {
    const [stored] = await tx
      .insert(summaries)
      .values({ userId: job.userId, articleId: article.id, model, ...values })
      .onConflictDoUpdate({ target: [summaries.articleId, summaries.model], set: values })
      .returning();
    await retranslate(tx, stored!);
  });
  await refreshSearchVector(db, article.id);
}

export async function summarizeFailed(db: Db, job: Job, failure: JobFailure): Promise<void> {
  if (!job.articleId || !isSummaryModel(job.payload.model)) return;
  await db
    .update(summaries)
    .set({
      status: failure.willRetry ? "pending" : "failed",
      error: failure.text,
      errorMessage: failure.message,
      stopReason: failure.stopReason,
    })
    .where(
      and(
        eq(summaries.articleId, job.articleId),
        eq(summaries.model, job.payload.model),
        eq(summaries.userId, job.userId),
      ),
    );
}
