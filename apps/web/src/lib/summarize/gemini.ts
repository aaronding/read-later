import {
  ApiError,
  BlockedReason,
  FinishReason,
  GoogleGenAI,
  ThinkingLevel,
  VideoMetadataContentLayer,
  type GenerateContentResponse,
  type GenerateContentResponseUsageMetadata,
} from "@google/genai";
import { estimateCostUsd, type ModelPrice, type SummaryModel } from "@/config/models";
import type { StoredMessage } from "@/i18n/stored-message";
import { errorMessage } from "@/lib/error-message";
import { parseGeminiYoutubeTranscript, type YoutubeCaptionCue } from "@/lib/extract/youtube";
import {
  MAX_ERROR_DETAIL,
  MAX_TOKENS,
  QA_MAX_TOKENS,
  SUMMARY_FAILURES,
  SummaryError,
  callTimeoutMs,
  qaTimeoutMs,
  summaryEffort,
  type Effort,
  type FailureMessages,
  type ModelAnswer,
  type ModelRequest,
  type ModelUsage,
  type TextStreamAnswer,
  type TextStreamRequest,
} from "./shared";

let geminiClient: GoogleGenAI | undefined;

function getGeminiClient(): GoogleGenAI {
  // Reads GEMINI_API_KEY from the environment.
  // One SDK retry (2 attempts total); the job queue retries again later with backoff.
  geminiClient ??= new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { timeout: 90_000, retryOptions: { attempts: 2 } },
  });
  return geminiClient;
}

/** Tests swap in a fake client. */
export function setGeminiClient(fake: GoogleGenAI | undefined): void {
  geminiClient = fake;
}

/** Maps SUMMARY_EFFORT onto Gemini 4's thinking levels. */
export function geminiThinkingLevel(effort: Effort): ThinkingLevel {
  switch (effort) {
    case "low":
      return ThinkingLevel.LOW;
    case "medium":
      return ThinkingLevel.MEDIUM;
    case "high":
      return ThinkingLevel.HIGH;
    case "xhigh":
    case "max":
      return ThinkingLevel.XHIGH;
  }
}

const DECLINED_FINISH_REASONS = new Set<string>([
  FinishReason.SAFETY,
  FinishReason.RECITATION,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
  FinishReason.ESCALATION,
  FinishReason.PUP_LIMITED_DISABLED,
]);

interface ParsedGeminiError {
  message: string | null;
  reasons: string[];
}

function looksLikeHtml(value: string): boolean {
  return /^\s*</.test(value);
}

/**
 * The SDK puts the raw JSON error body (sometimes prefixed by "got status: ...")
 * into ApiError.message. Pull out just the API's own message and error reasons,
 * leaving out proxy HTML pages and raw JSON noise.
 */
function parseGeminiErrorBody(raw: string): ParsedGeminiError {
  const brace = raw.indexOf("{");
  if (brace !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(brace)) as {
        error?: { message?: unknown; details?: Array<{ reason?: unknown }> };
      };
      if (parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object") {
        const rawMessage = typeof parsed.error.message === "string" ? parsed.error.message.trim() : "";
        const message = rawMessage && !looksLikeHtml(rawMessage) ? rawMessage.slice(0, MAX_ERROR_DETAIL) : null;
        const reasons = Array.isArray(parsed.error.details)
          ? parsed.error.details
              .map((detail) => (typeof detail?.reason === "string" ? detail.reason : null))
              .filter((reason): reason is string => reason !== null)
          : [];
        return { message, reasons };
      }
    } catch {
      // Not valid JSON; fall through to plain-text handling.
    }
  }
  const trimmed = raw.trim();
  const message =
    trimmed && !looksLikeHtml(trimmed) && !trimmed.startsWith("got status:")
      ? trimmed.slice(0, MAX_ERROR_DETAIL)
      : null;
  return { message, reasons: [] };
}

function isApiKeyError(status: number, parsed: ParsedGeminiError): boolean {
  if (status === 401) return true;
  if (parsed.reasons.some((reason) => reason.startsWith("API_KEY_"))) return true;
  if ((status === 400 || status === 403) && parsed.message && /\bapi[\s_-]?key\b/i.test(parsed.message)) {
    return true;
  }
  return false;
}

function isTooLongError(status: number, parsed: ParsedGeminiError): boolean {
  return (
    status === 400 &&
    parsed.message !== null &&
    /exceeds the maximum number of tokens|input token count.*exceeds|context length/i.test(parsed.message)
  );
}

/** True for Gemini API failures that may work on a later attempt. */
export function isRetryableGeminiApiError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500;
  }
  // Node fetch throws TypeError on network / connection errors.
  if (error instanceof TypeError) return true;
  return false;
}

/**
 * The Gemini error as the reader, the lists and Compare show it. Only the API's
 * own message is kept, and a refused key points at GEMINI_API_KEY.
 */
export function describeGeminiApiError(
  error: ApiError,
  failures: FailureMessages = SUMMARY_FAILURES,
): StoredMessage {
  const parsed = parseGeminiErrorBody(error.message);
  if (isApiKeyError(error.status, parsed)) {
    const values = { variable: "GEMINI_API_KEY", vercel: "Vercel" };
    return parsed.message
      ? errorMessage(failures.apiKeyRejectedWithDetail, { ...values, detail: parsed.message })
      : errorMessage(failures.apiKeyRejected, values);
  }
  if (isTooLongError(error.status, parsed)) {
    return errorMessage(failures.tooLong);
  }
  if (!error.status) {
    const detail = parsed.message ?? error.message.slice(0, MAX_ERROR_DETAIL);
    return errorMessage("summary.apiError", { detail });
  }
  const status = String(error.status);
  return parsed.message
    ? errorMessage("summary.apiErrorStatusWithDetail", { status, detail: parsed.message })
    : errorMessage("summary.apiErrorStatus", { status });
}

function geminiUsageOf(
  requested: string,
  servedModel: string,
  effort: Effort,
  started: number,
  stopReason: string | null,
  meta?: GenerateContentResponseUsageMetadata,
  priceOverride?: ModelPrice | null,
): ModelUsage {
  const inputTokens = (meta?.promptTokenCount ?? 0) + (meta?.toolUsePromptTokenCount ?? 0);
  // Gemini bills thought tokens at the output token rate.
  const outputTokens = (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0);
  const costUsd =
    (priceOverride ? estimateCostUsd(requested, inputTokens, outputTokens, priceOverride) : null) ??
    estimateCostUsd(servedModel, inputTokens, outputTokens) ??
    estimateCostUsd(requested, inputTokens, outputTokens);
  return {
    servedModel,
    effort,
    inputTokens,
    outputTokens,
    costUsd,
    durationMs: Date.now() - started,
    stopReason,
  };
}

function chunkText(chunk: GenerateContentResponse): string {
  if (typeof chunk.text === "string") return chunk.text;
  const parts = chunk.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  let out = "";
  for (const part of parts) {
    if (typeof part.text === "string" && !part.thought) out += part.text;
  }
  return out;
}

function connectionDetail(error: TypeError): string {
  const cause = error.cause as { message?: unknown } | undefined;
  const raw = typeof cause?.message === "string" && cause.message ? cause.message : error.message;
  return raw.slice(0, MAX_ERROR_DETAIL);
}

/**
 * One Gemini request for structured JSON, mirroring askClaude: streamed, with
 * thinking configured from SUMMARY_EFFORT, an overall time limit, usage
 * accounting (including partial streams) and normalized SummaryErrors.
 */
export async function askGemini({ model, price, system, user, schema, failures, onAnswer }: ModelRequest): Promise<ModelAnswer> {
  if (!geminiClient && !process.env.GEMINI_API_KEY) {
    throw new SummaryError(errorMessage(failures.apiKeyRejected, { variable: "GEMINI_API_KEY", vercel: "Vercel" }), false);
  }

  const effort = summaryEffort();
  const started = Date.now();
  const signal = AbortSignal.timeout(callTimeoutMs());

  let servedModel: string = model;
  let lastUsage: GenerateContentResponseUsageMetadata | undefined;
  let promptBlockReason: string | null = null;
  let finishReason: string | null = null;
  let text = "";

  try {
    const stream = await getGeminiClient().models.generateContentStream({
      model,
      contents: user,
      config: {
        systemInstruction: system,
        maxOutputTokens: MAX_TOKENS,
        responseMimeType: "application/json",
        responseJsonSchema: schema,
        thinkingConfig: { thinkingLevel: geminiThinkingLevel(effort) },
        abortSignal: signal,
      },
    });
    for await (const chunk of stream) {
      if (chunk.modelVersion) servedModel = chunk.modelVersion.replace(/^models\//, "");
      if (chunk.usageMetadata) lastUsage = chunk.usageMetadata;
      if (chunk.promptFeedback?.blockReason) promptBlockReason = chunk.promptFeedback.blockReason;
      const candidate = chunk.candidates?.[0];
      if (candidate?.finishReason) finishReason = candidate.finishReason;
      text += chunkText(chunk);
    }
  } catch (error) {
    // A stream that reported usage reached Gemini, and what it used so far counts.
    if (lastUsage) {
      await onAnswer(geminiUsageOf(model, servedModel, effort, started, finishReason ?? promptBlockReason, lastUsage, price));
    }
    if (signal.aborted) {
      throw new SummaryError(errorMessage("summary.timeout"), true);
    }
    if (error instanceof ApiError) {
      throw new SummaryError(describeGeminiApiError(error, failures), isRetryableGeminiApiError(error));
    }
    if (error instanceof TypeError) {
      throw new SummaryError(errorMessage("summary.apiError", { detail: connectionDetail(error) }), true);
    }
    throw error;
  }

  const stopReason = finishReason ?? promptBlockReason;
  const usage = geminiUsageOf(model, servedModel, effort, started, stopReason, lastUsage, price);
  await onAnswer(usage);

  if (promptBlockReason && promptBlockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED) {
    throw new SummaryError(errorMessage(failures.declined), false, promptBlockReason);
  }
  if (finishReason && DECLINED_FINISH_REASONS.has(finishReason)) {
    throw new SummaryError(errorMessage(failures.declined), false, finishReason);
  }
  if (finishReason === FinishReason.MAX_TOKENS) {
    throw new SummaryError(errorMessage(failures.cutOff), false, finishReason);
  }
  if (!text.trim()) {
    throw new SummaryError(errorMessage(failures.empty), true, stopReason);
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SummaryError(errorMessage(failures.badFormat), true, stopReason);
  }
  return { json, ...usage };
}

/**
 * One Gemini plain-text streaming request (for interactive "Ask this article"
 * Q&A): streams visible text deltas immediately while omitting thought parts,
 * accounts for usage including partial streams, and normalizes failures.
 */
export async function streamGeminiText({
  model,
  price,
  system,
  messages,
  maxTokens = QA_MAX_TOKENS,
  effort = "low",
  signal: callerSignal,
  failures,
  onDelta,
  onAnswer,
}: TextStreamRequest): Promise<TextStreamAnswer> {
  if (!geminiClient && !process.env.GEMINI_API_KEY) {
    throw new SummaryError(errorMessage(failures.apiKeyRejected, { variable: "GEMINI_API_KEY", vercel: "Vercel" }), false);
  }

  const started = Date.now();
  const timeoutSignal = AbortSignal.timeout(qaTimeoutMs());
  const signal = callerSignal ? AbortSignal.any([timeoutSignal, callerSignal]) : timeoutSignal;

  let servedModel: string = model;
  let lastUsage: GenerateContentResponseUsageMetadata | undefined;
  let promptBlockReason: string | null = null;
  let finishReason: string | null = null;
  let text = "";

  try {
    const stream = await getGeminiClient().models.generateContentStream({
      model,
      contents: messages.map((msg) => ({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: msg.content }],
      })),
      config: {
        systemInstruction: system,
        maxOutputTokens: maxTokens,
        thinkingConfig: { thinkingLevel: geminiThinkingLevel(effort) },
        abortSignal: signal,
      },
    });
    for await (const chunk of stream) {
      if (chunk.modelVersion) servedModel = chunk.modelVersion.replace(/^models\//, "");
      if (chunk.usageMetadata) lastUsage = chunk.usageMetadata;
      if (chunk.promptFeedback?.blockReason) promptBlockReason = chunk.promptFeedback.blockReason;
      const candidate = chunk.candidates?.[0];
      if (candidate?.finishReason) finishReason = candidate.finishReason;
      const delta = chunkText(chunk);
      if (delta) {
        text += delta;
        onDelta(delta);
      }
    }
  } catch (error) {
    if (lastUsage) {
      await onAnswer(geminiUsageOf(model, servedModel, effort, started, finishReason ?? promptBlockReason, lastUsage, price));
    }
    if (timeoutSignal.aborted) {
      throw new SummaryError(errorMessage("summary.timeout"), true);
    }
    if (callerSignal?.aborted) {
      throw error;
    }
    if (error instanceof ApiError) {
      throw new SummaryError(describeGeminiApiError(error, failures), isRetryableGeminiApiError(error));
    }
    if (error instanceof TypeError) {
      throw new SummaryError(errorMessage("summary.apiError", { detail: connectionDetail(error) }), true);
    }
    throw error;
  }

  const stopReason = finishReason ?? promptBlockReason;
  const usage = geminiUsageOf(model, servedModel, effort, started, stopReason, lastUsage, price);
  await onAnswer(usage);

  if (promptBlockReason && promptBlockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED) {
    throw new SummaryError(errorMessage(failures.declined), false, promptBlockReason);
  }
  if (finishReason && DECLINED_FINISH_REASONS.has(finishReason)) {
    throw new SummaryError(errorMessage(failures.declined), false, finishReason);
  }
  if (!text.trim()) {
    if (finishReason === FinishReason.MAX_TOKENS) {
      throw new SummaryError(errorMessage(failures.cutOff), false, finishReason);
    }
    throw new SummaryError(errorMessage(failures.empty), true, stopReason);
  }

  return { text: text.trim(), ...usage };
}

export const YOUTUBE_TRANSCRIBE_MODEL: SummaryModel = "gemini-4-hydrogen";

const YOUTUBE_TRANSCRIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["language", "segments"],
  properties: {
    language: { type: "string" },
    segments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["startSec", "text"],
        properties: {
          startSec: { type: "integer" },
          text: { type: "string" },
        },
      },
    },
  },
} as const;

const YOUTUBE_TRANSCRIPT_PROMPT =
  "Return the full spoken transcript of this video as JSON, grouped into clean ~45-second paragraphs with accurate punctuation and startSec timestamps (integer seconds). Keep the original spoken language and set language to its BCP-47 code (for example en, fr, zh-Hans). Do not summarize or omit sections. If no spoken transcript is available, return an empty segments array.";

const YOUTUBE_TRANSCRIBE_TIMEOUT_MS = 120_000;
const YOUTUBE_TRANSCRIBE_MAX_TOKENS = 32_768;

export interface YoutubeTranscriptionRequest {
  videoUrl: string;
  model?: string;
  price?: ModelPrice | null;
  /** Fall back to the AUDIO layer when TRANSCRIPT returns empty (caller should bound by duration). */
  allowAudioFallback?: boolean;
  onAnswer: (usage: ModelUsage) => Promise<void>;
}

export interface YoutubeTranscriptionResult {
  language: string | null;
  captions: YoutubeCaptionCue[];
}

async function runYoutubeLayer(
  videoUrl: string,
  model: string,
  layer: VideoMetadataContentLayer,
  onAnswer: (usage: ModelUsage) => Promise<void>,
  price?: ModelPrice | null,
): Promise<YoutubeTranscriptionResult | null> {
  const started = Date.now();
  const signal = AbortSignal.timeout(YOUTUBE_TRANSCRIBE_TIMEOUT_MS);
  const effort: Effort = "low";

  let servedModel: string = model;
  let lastUsage: GenerateContentResponseUsageMetadata | undefined;
  let promptBlockReason: string | null = null;
  let finishReason: string | null = null;
  let text = "";

  try {
    const stream = await getGeminiClient().models.generateContentStream({
      model,
      contents: [
        {
          role: "user",
          parts: [
            {
              fileData: { fileUri: videoUrl, mimeType: "video/*" },
              videoMetadata: { contentLayers: [layer] },
            },
            { text: YOUTUBE_TRANSCRIPT_PROMPT },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseJsonSchema: YOUTUBE_TRANSCRIPT_SCHEMA,
        maxOutputTokens: YOUTUBE_TRANSCRIBE_MAX_TOKENS,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: signal,
      },
    });
    for await (const chunk of stream) {
      if (chunk.modelVersion) servedModel = chunk.modelVersion.replace(/^models\//, "");
      if (chunk.usageMetadata) lastUsage = chunk.usageMetadata;
      if (chunk.promptFeedback?.blockReason) promptBlockReason = chunk.promptFeedback.blockReason;
      const candidate = chunk.candidates?.[0];
      if (candidate?.finishReason) finishReason = candidate.finishReason;
      text += chunkText(chunk);
    }
  } catch (error) {
    if (lastUsage) {
      await onAnswer(
        geminiUsageOf(model, servedModel, effort, started, finishReason ?? promptBlockReason, lastUsage, price),
      );
    }
    console.warn(`Gemini YouTube ${layer} fallback failed:`, error instanceof Error ? error.message : String(error));
    return null;
  }

  const stopReason = finishReason ?? promptBlockReason;
  await onAnswer(geminiUsageOf(model, servedModel, effort, started, stopReason, lastUsage, price));

  if (promptBlockReason && promptBlockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED) return null;
  if (finishReason && DECLINED_FINISH_REASONS.has(finishReason)) return null;
  if (!text.trim()) return null;

  try {
    const parsed = parseGeminiYoutubeTranscript(JSON.parse(text));
    return parsed.captions.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Fetches a public YouTube video's transcript via Gemini's native YouTube URL
 * handling (using the low-cost TRANSCRIPT layer first, and optionally AUDIO for
 * bounded-length videos without captions). Returns null when Gemini is not
 * configured or cannot transcribe the video.
 */
export async function transcribeYoutubeWithGemini({
  videoUrl,
  model = YOUTUBE_TRANSCRIBE_MODEL,
  price,
  allowAudioFallback = false,
  onAnswer,
}: YoutubeTranscriptionRequest): Promise<YoutubeTranscriptionResult | null> {
  if (!geminiClient && !process.env.GEMINI_API_KEY?.trim()) return null;

  const fromTranscript = await runYoutubeLayer(videoUrl, model, VideoMetadataContentLayer.TRANSCRIPT, onAnswer, price);
  if (fromTranscript) return fromTranscript;
  if (!allowAudioFallback) return null;
  return runYoutubeLayer(videoUrl, model, VideoMetadataContentLayer.AUDIO, onAnswer, price);
}
