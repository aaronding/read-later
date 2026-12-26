import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import {
  MODEL_INFO,
  defaultServerFallback,
  estimateCostUsd,
  isSummaryModel,
  modelProvider,
  type ModelPrice,
} from "@/config/models";
import type { StoredMessage } from "@/i18n/stored-message";
import { errorMessage } from "@/lib/error-message";
import {
  askGemini,
  describeGeminiApiError,
  geminiThinkingLevel,
  isRetryableGeminiApiError,
  setGeminiClient,
  streamGeminiText,
} from "./gemini";
import {
  SUMMARY_JSON_SCHEMA,
  SUMMARY_SYSTEM_PROMPT,
  buildUserMessage,
  keyPointCount,
  prepareArticleText,
  type PromptArticle,
} from "./prompt";
import {
  MAX_ERROR_DETAIL,
  MAX_TOKENS,
  QA_MAX_TOKENS,
  SUMMARY_FAILURES,
  SummaryError,
  callTimeoutMs,
  maxInputChars,
  qaTimeoutMs,
  summaryEffort,
  type Effort,
  type FailureMessages,
  type ModelAnswer,
  type ModelRequest,
  type ModelRuntimeOptions,
  type ModelUsage,
  type TextStreamAnswer,
  type TextStreamRequest,
} from "./shared";

export {
  SummaryError,
  describeGeminiApiError,
  geminiThinkingLevel,
  isRetryableGeminiApiError,
  maxInputChars,
  setGeminiClient,
  summaryEffort,
  type Effort,
  type FailureMessages,
  type ModelAnswer,
  type ModelRequest,
  type ModelUsage,
};

export type ClaudeRequest = ModelRequest;
export type ClaudeUsage = ModelUsage;
export type ClaudeAnswer = ModelAnswer;

let client: Anthropic | undefined;

function getClient(): Anthropic {
  // Reads ANTHROPIC_API_KEY from the environment.
  // One SDK retry; the job queue retries again later with backoff.
  client ??= new Anthropic({ maxRetries: 1, timeout: 90_000 });
  return client;
}

/** Tests swap in a fake client. */
export function setAnthropicClient(fake: Anthropic | undefined): void {
  client = fake;
}

const SummaryOutput = z.object({
  language: z.string().optional(),
  tldr: z.string().trim().min(1),
  key_points: z.array(z.string()).min(1),
  suggested_tags: z.array(z.string()).default([]),
});

export interface SummaryResult {
  model: string;
  servedModel: string;
  effort: Effort;
  language: string | null;
  tldr: string;
  keyPoints: string[];
  suggestedTags: string[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  durationMs: number;
  stopReason: string | null;
  partial: boolean;
  inputChars: number;
  totalChars: number;
}

function dedupe(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (trimmed && !seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function supportsServerFallback(model: string, override?: boolean): boolean {
  if (override !== undefined) return override;
  return isSummaryModel(model) ? MODEL_INFO[model].serverFallback : defaultServerFallback(model);
}

/**
 * Token use and cost across every attempt in the response. With refusal
 * fallbacks, usage.iterations lists the declined attempt and the fallback
 * model's answer separately, each with its own model and price. Counting all
 * of them gives an upper estimate.
 */
function usageTotals(message: Anthropic.Beta.BetaMessage, requested: string, priceOverride?: ModelPrice | null) {
  const iterations = message.usage.iterations?.filter(
    (entry): entry is Anthropic.Beta.BetaMessageIterationUsage | Anthropic.Beta.BetaFallbackMessageIterationUsage =>
      entry.type === "message" || entry.type === "fallback_message",
  );
  const attempts = iterations?.length
    ? iterations.map((entry) => ({
        model: entry.model ?? requested,
        input: entry.input_tokens + entry.cache_read_input_tokens + entry.cache_creation_input_tokens,
        output: entry.output_tokens,
      }))
    : [
        {
          model: message.model ?? requested,
          input:
            message.usage.input_tokens +
            (message.usage.cache_read_input_tokens ?? 0) +
            (message.usage.cache_creation_input_tokens ?? 0),
          output: message.usage.output_tokens,
        },
      ];
  let cost: number | null = 0;
  for (const attempt of attempts) {
    const matchesRequested = attempt.model === requested || attempt.model.startsWith(`${requested}-`);
    const part = estimateCostUsd(attempt.model, attempt.input, attempt.output, matchesRequested ? priceOverride : undefined);
    cost = cost === null || part === null ? null : cost + part;
  }
  return {
    inputTokens: attempts.reduce((sum, a) => sum + a.input, 0),
    outputTokens: attempts.reduce((sum, a) => sum + a.output, 0),
    costUsd: cost,
  };
}

/** True for API failures that may work on a later attempt. */
export function isRetryableApiError(error: unknown): boolean {
  // Most specific first.
  if (error instanceof Anthropic.APIUserAbortError) return false;
  if (error instanceof Anthropic.APIConnectionError) return true; // includes timeouts
  if (error instanceof Anthropic.RateLimitError) return true;
  if (error instanceof Anthropic.InternalServerError) return true; // 5xx, including 529 overloaded
  if (error instanceof Anthropic.ConflictError) return true;
  // An error event in the middle of a stream comes without an HTTP status,
  // and the SDK doesn't retry it.
  if (error instanceof Anthropic.APIError && error.status === undefined && error.type && TRANSIENT_STREAM_ERRORS.has(error.type)) {
    return true;
  }
  if (error instanceof Anthropic.APIError) return false; // 400, 401, 403, 404, 422
  return false;
}

const TRANSIENT_STREAM_ERRORS = new Set(["overloaded_error", "api_error", "rate_limit_error", "timeout_error"]);

// Product names go into the messages as values, so they are never translated.

/**
 * The error as the reader, the lists and Compare show it. The SDK's own
 * message is the status followed by the raw body (JSON, or a proxy's HTML
 * page), so only the API's own message is kept, and a refused key says what
 * to do about it.
 */
export function describeApiError(
  error: InstanceType<typeof Anthropic.APIError>,
  failures: FailureMessages = SUMMARY_FAILURES,
): StoredMessage {
  const body = error.error as { error?: { message?: unknown } } | undefined;
  const apiMessage = typeof body?.error?.message === "string" ? body.error.message.slice(0, MAX_ERROR_DETAIL) : null;
  if (error instanceof Anthropic.AuthenticationError) {
    const values = { variable: "ANTHROPIC_API_KEY", vercel: "Vercel" };
    return apiMessage
      ? errorMessage(failures.apiKeyRejectedWithDetail, { ...values, detail: apiMessage })
      : errorMessage(failures.apiKeyRejected, values);
  }
  if (error.status === undefined) {
    const detail = apiMessage ?? error.message.slice(0, MAX_ERROR_DETAIL);
    return errorMessage("summary.apiError", { detail });
  }
  const status = String(error.status);
  return apiMessage
    ? errorMessage("summary.apiErrorStatusWithDetail", { status, detail: apiMessage })
    : errorMessage("summary.apiErrorStatus", { status });
}

/**
 * One Claude request for structured JSON: streamed, with adaptive thinking,
 * an overall time limit and, where the model has one, the server-side refusal
 * fallback. Failures become SummaryErrors with the request's own messages.
 */
export async function askClaude({
  model,
  serverFallback,
  price,
  system,
  user,
  schema,
  failures,
  onAnswer,
}: ModelRequest): Promise<ModelAnswer> {
  const effort = summaryEffort();
  const started = Date.now();

  const usageOf = (answer: Anthropic.Beta.BetaMessage): ModelUsage => ({
    servedModel: answer.model ?? model,
    effort,
    ...usageTotals(answer, model, price),
    durationMs: Date.now() - started,
    stopReason: answer.stop_reason ?? null,
  });

  let message: Anthropic.Beta.BetaMessage;
  const signal = AbortSignal.timeout(callTimeoutMs());
  let stream: { currentMessage?: Anthropic.Beta.BetaMessage } | undefined;
  try {
    const opened = getClient().beta.messages.stream({
      model,
      max_tokens: MAX_TOKENS,
      system,
      messages: [{ role: "user", content: user }],
      thinking: { type: "adaptive" },
      output_config: { effort, format: { type: "json_schema", schema } },
      // Opus 5.5/5.6 and Sonnet 5.5/5.6: if a safety classifier declines the request,
      // the API retries it on Anthropic's recommended fallback model. Haiku 5.5
      // has no server-side fallback, so the parameter is left off.
      ...(supportsServerFallback(model, serverFallback)
        ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
        : {}),
    }, { signal });
    stream = opened;
    message = await opened.finalMessage();
  } catch (error) {
    // A stream that had begun reached Claude, and what it used so far counts.
    const partial = stream?.currentMessage;
    if (partial) await onAnswer(usageOf(partial));
    if (signal.aborted) {
      throw new SummaryError(errorMessage("summary.timeout"), true);
    }
    if (error instanceof Anthropic.APIError) {
      throw new SummaryError(describeApiError(error, failures), isRetryableApiError(error));
    }
    throw error;
  }

  const usage = usageOf(message);
  await onAnswer(usage);

  // Check why the model stopped before reading any content.
  if (message.stop_reason === "refusal") {
    const category = message.stop_details?.category;
    throw new SummaryError(
      category ? errorMessage(failures.declinedCategory, { category }) : errorMessage(failures.declined),
      false,
      "refusal",
    );
  }
  if (message.stop_reason === "max_tokens") {
    // The same request would most likely stop the same way, so this isn't
    // retried automatically; Retry in the app tries again on purpose.
    throw new SummaryError(errorMessage(failures.cutOff), false, "max_tokens");
  }
  if (message.stop_reason === "model_context_window_exceeded") {
    throw new SummaryError(errorMessage(failures.tooLong), false, message.stop_reason);
  }

  // After a refusal fallback, content holds the declined model's partial
  // answer, a "fallback" marker, then the fallback model's answer: read only
  // what follows the last marker.
  const lastFallback = message.content.findLastIndex((block) => block.type === "fallback");
  const text = message.content.slice(lastFallback + 1).find((block) => block.type === "text");
  if (!text || text.type !== "text") {
    throw new SummaryError(errorMessage(failures.empty), true, message.stop_reason);
  }
  let json: unknown;
  try {
    json = JSON.parse(text.text);
  } catch {
    throw new SummaryError(errorMessage(failures.badFormat), true, message.stop_reason);
  }
  return { json, ...usage };
}

/**
 * One request for structured JSON, routed to the model's provider (Anthropic
 * or Google). Both summaries and translations go through here.
 */
export async function askModel(request: ModelRequest): Promise<ModelAnswer> {
  if ((request.provider ?? modelProvider(request.model)) === "google") {
    return askGemini(request);
  }
  return askClaude(request);
}

/**
 * One Claude plain-text streaming request (for interactive "Ask this article"
 * Q&A): forwards visible text deltas live, records usage, and normalizes errors.
 */
export async function streamClaudeText({
  model,
  serverFallback,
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
  const started = Date.now();
  const usageOf = (answer: Anthropic.Beta.BetaMessage): ModelUsage => ({
    servedModel: answer.model ?? model,
    effort,
    ...usageTotals(answer, model, price),
    durationMs: Date.now() - started,
    stopReason: answer.stop_reason ?? null,
  });

  const timeoutSignal = AbortSignal.timeout(qaTimeoutMs());
  const signal = callerSignal ? AbortSignal.any([timeoutSignal, callerSignal]) : timeoutSignal;
  let message: Anthropic.Beta.BetaMessage;
  let streamed = "";
  let stream: { currentMessage?: Anthropic.Beta.BetaMessage } | undefined;

  try {
    const opened = getClient().beta.messages.stream(
      {
        model,
        max_tokens: maxTokens,
        system,
        messages,
        thinking: { type: "adaptive" },
        output_config: { effort },
        ...(supportsServerFallback(model, serverFallback)
          ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
          : {}),
      },
      { signal },
    );
    stream = opened;
    if (typeof opened.on === "function") {
      opened.on("text", (delta) => {
        if (!delta) return;
        streamed += delta;
        onDelta(delta);
      });
    }
    message = await opened.finalMessage();
  } catch (error) {
    const partial = stream?.currentMessage;
    if (partial) await onAnswer(usageOf(partial));
    if (timeoutSignal.aborted) {
      throw new SummaryError(errorMessage("summary.timeout"), true);
    }
    if (callerSignal?.aborted) {
      throw error;
    }
    if (error instanceof Anthropic.APIError) {
      throw new SummaryError(describeApiError(error, failures), isRetryableApiError(error));
    }
    throw error;
  }

  const usage = usageOf(message);
  await onAnswer(usage);

  if (message.stop_reason === "refusal") {
    const category = message.stop_details?.category;
    throw new SummaryError(
      category ? errorMessage(failures.declinedCategory, { category }) : errorMessage(failures.declined),
      false,
      "refusal",
    );
  }
  if (message.stop_reason === "model_context_window_exceeded") {
    throw new SummaryError(errorMessage(failures.tooLong), false, message.stop_reason);
  }

  const lastFallback = message.content.findLastIndex((block) => block.type === "fallback");
  const finalBlocks = message.content
    .slice(lastFallback + 1)
    .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
  const finalText = finalBlocks || streamed;
  if (!streamed && finalText) onDelta(finalText);

  if (!finalText.trim()) {
    if (message.stop_reason === "max_tokens") {
      throw new SummaryError(errorMessage(failures.cutOff), false, "max_tokens");
    }
    throw new SummaryError(errorMessage(failures.empty), true, message.stop_reason);
  }

  return { text: finalText.trim(), ...usage };
}

/** One plain-text streaming request, routed to the model's provider. */
export async function streamModelText(request: TextStreamRequest): Promise<TextStreamAnswer> {
  if ((request.provider ?? modelProvider(request.model)) === "google") {
    return streamGeminiText(request);
  }
  return streamClaudeText(request);
}

export interface SummarizeInput extends ModelRuntimeOptions {
  model: string;
  article: PromptArticle;
  existingTags: string[];
  onAnswer: ModelRequest["onAnswer"];
}

export async function summarizeArticle({
  model,
  provider,
  serverFallback,
  price,
  article,
  existingTags,
  onAnswer,
}: SummarizeInput): Promise<SummaryResult> {
  const prepared = prepareArticleText(article.text, maxInputChars());
  // From the whole article, so one cut for length still gets a long one's points.
  const keyPoints = keyPointCount(article.text);
  const answer = await askModel({
    model,
    provider,
    serverFallback,
    price,
    system: SUMMARY_SYSTEM_PROMPT,
    user: buildUserMessage(article, prepared, existingTags, keyPoints),
    schema: SUMMARY_JSON_SCHEMA,
    failures: SUMMARY_FAILURES,
    onAnswer,
  });
  const parsed = SummaryOutput.safeParse(answer.json);
  if (!parsed.success) {
    throw new SummaryError(errorMessage("summary.badFormat"), true, answer.stopReason);
  }
  const { json: _json, ...call } = answer;

  return {
    model,
    ...call,
    language: parsed.data.language?.trim() || null,
    tldr: parsed.data.tldr.trim(),
    // The schema can't enforce the counts, so they are enforced here.
    keyPoints: dedupe(parsed.data.key_points).slice(0, keyPoints),
    suggestedTags: dedupe(parsed.data.suggested_tags.map((tag) => tag.replace(/^#/, ""))).slice(0, 3),
    // Covers only part of the article: cut for length, or only a preview was saved.
    partial: prepared.partial || Boolean(article.previewOnly),
    inputChars: prepared.inputChars,
    totalChars: prepared.totalChars,
  };
}
