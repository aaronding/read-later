import Anthropic from "@anthropic-ai/sdk";
import { ApiError, BlockedReason, FinishReason, ThinkingLevel, type GenerateContentResponse, type GoogleGenAI } from "@google/genai";
import { afterEach, describe, expect, it } from "vitest";
import { estimateCostUsd, lookupKnownModelPrice } from "@/config/models";
import { englishText } from "@/i18n/stored-message";
import { YOUTUBE_TRANSCRIBE_MODEL, transcribeYoutubeWithGemini } from "./gemini";
import {
  SummaryError,
  describeApiError,
  describeGeminiApiError,
  geminiThinkingLevel,
  isRetryableApiError,
  isRetryableGeminiApiError,
  setAnthropicClient,
  setGeminiClient,
  summarizeArticle,
  type ModelUsage,
} from "./summarize";

const headers = new Headers();
const body = (type: string, message: string) => ({ type: "error", error: { type, message }, request_id: "req_1" });

// describeApiError's message, in English.
const inEnglish = (error: InstanceType<typeof Anthropic.APIError>) => englishText(describeApiError(error));

describe("describeApiError", () => {
  it("keeps the API's own message, not the raw JSON", async () => {
    const error = Anthropic.APIError.generate(400, body("invalid_request_error", "max_tokens: too large"), undefined, headers);
    expect(describeApiError(error)).toEqual({
      key: "summary.apiErrorStatusWithDetail",
      values: { status: "400", detail: "max_tokens: too large" },
    });
    expect(await inEnglish(error)).toBe("AI service error 400: max_tokens: too large");
  });

  it("says what to do about a refused key", async () => {
    const error = Anthropic.APIError.generate(401, body("authentication_error", "invalid x-api-key"), undefined, headers);
    expect(describeApiError(error)).toMatchObject({
      key: "summary.apiKeyRejectedWithDetail",
      values: { detail: "invalid x-api-key", variable: "ANTHROPIC_API_KEY" },
    });
    expect(await inEnglish(error)).toMatch(/^The AI service didn’t accept the API key \(invalid x-api-key\)\. Check ANTHROPIC_API_KEY/);
  });

  it("leaves out a body that isn't the API's JSON, such as a proxy's HTML page", async () => {
    const error = Anthropic.APIError.generate(502, undefined, "<html><body>Bad gateway</body></html>", headers);
    expect(await inEnglish(error)).toBe("AI service error 502.");
  });

  it("describes connection failures and errors in the middle of a stream", async () => {
    expect(await inEnglish(new Anthropic.APIConnectionError({ message: "socket hang up" }))).toBe("AI service error: socket hang up");
    const midStream = new Anthropic.APIError(undefined, body("overloaded_error", "Overloaded"), undefined, headers, "overloaded_error");
    expect(await inEnglish(midStream)).toBe("AI service error: Overloaded");
  });

  it("keeps a long message short", async () => {
    const error = Anthropic.APIError.generate(400, body("invalid_request_error", "x".repeat(5_000)), undefined, headers);
    expect((await inEnglish(error)).length).toBeLessThan(400);
  });
});

describe("isRetryableApiError", () => {
  it("retries an overload reported in the middle of a stream", () => {
    const midStream = (type: string) => new Anthropic.APIError(undefined, body(type, "…"), undefined, headers, type as never);
    expect(isRetryableApiError(midStream("overloaded_error"))).toBe(true);
    expect(isRetryableApiError(midStream("api_error"))).toBe(true);
    expect(isRetryableApiError(midStream("invalid_request_error"))).toBe(false);
  });

  it("doesn't retry a refused key or a bad request", () => {
    expect(isRetryableApiError(Anthropic.APIError.generate(401, body("authentication_error", "invalid x-api-key"), undefined, headers))).toBe(false);
    expect(isRetryableApiError(Anthropic.APIError.generate(400, body("invalid_request_error", "bad"), undefined, headers))).toBe(false);
    expect(isRetryableApiError(Anthropic.APIError.generate(529, body("overloaded_error", "Overloaded"), undefined, headers))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------

const geminiBody = (code: number, message: string, status: string, details?: unknown[]) =>
  JSON.stringify({ error: { code, message, status, ...(details ? { details } : {}) } });

const geminiInEnglish = (error: ApiError) => englishText(describeGeminiApiError(error));

describe("describeGeminiApiError", () => {
  it("keeps the API's own message from raw JSON and mid-stream status prefixes", async () => {
    const bad = new ApiError({ status: 400, message: geminiBody(400, "Invalid schema", "INVALID_ARGUMENT") });
    expect(describeGeminiApiError(bad)).toEqual({
      key: "summary.apiErrorStatusWithDetail",
      values: { status: "400", detail: "Invalid schema" },
    });
    expect(await geminiInEnglish(bad)).toBe("AI service error 400: Invalid schema");

    const midStream = new ApiError({
      status: 503,
      message: `got status: UNAVAILABLE. ${geminiBody(503, "The model is overloaded.", "UNAVAILABLE")}`,
    });
    expect(await geminiInEnglish(midStream)).toBe("AI service error 503: The model is overloaded.");
  });

  it("says what to do about a refused key, naming GEMINI_API_KEY", async () => {
    const invalid = new ApiError({
      status: 400,
      message: geminiBody(400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT", [
        { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" },
      ]),
    });
    expect(describeGeminiApiError(invalid)).toMatchObject({
      key: "summary.apiKeyRejectedWithDetail",
      values: { detail: "API key not valid. Please pass a valid API key.", variable: "GEMINI_API_KEY" },
    });
    expect(await geminiInEnglish(invalid)).toMatch(
      /^The AI service didn’t accept the API key \(API key not valid\. Please pass a valid API key\.\)\. Check GEMINI_API_KEY/,
    );

    const unauthorized = new ApiError({ status: 401, message: geminiBody(401, "Request is missing required authentication credential.", "UNAUTHENTICATED") });
    expect(describeGeminiApiError(unauthorized)).toMatchObject({
      key: "summary.apiKeyRejectedWithDetail",
      values: { variable: "GEMINI_API_KEY" },
    });
  });

  it("leaves out a proxy's HTML page and keeps long messages short", async () => {
    const html = new ApiError({ status: 502, message: geminiBody(502, "<html><body>Bad gateway</body></html>", "Bad Gateway") });
    expect(await geminiInEnglish(html)).toBe("AI service error 502.");

    const long = new ApiError({ status: 400, message: geminiBody(400, "x".repeat(5_000), "INVALID_ARGUMENT") });
    expect((await geminiInEnglish(long)).length).toBeLessThan(400);
  });

  it("maps context-limit errors to summary.tooLong", () => {
    const tooLong = new ApiError({
      status: 400,
      message: geminiBody(400, "The input token count (1500000) exceeds the maximum number of tokens allowed (1048576).", "INVALID_ARGUMENT"),
    });
    expect(describeGeminiApiError(tooLong)).toEqual({ key: "summary.tooLong" });
  });
});

describe("isRetryableGeminiApiError", () => {
  it("retries transient statuses and connection errors, not bad requests or refused keys", () => {
    expect(isRetryableGeminiApiError(new ApiError({ status: 429, message: "rate limit" }))).toBe(true);
    expect(isRetryableGeminiApiError(new ApiError({ status: 503, message: "unavailable" }))).toBe(true);
    expect(isRetryableGeminiApiError(new ApiError({ status: 408, message: "timeout" }))).toBe(true);
    expect(isRetryableGeminiApiError(new TypeError("fetch failed"))).toBe(true);
    expect(isRetryableGeminiApiError(new ApiError({ status: 400, message: "bad" }))).toBe(false);
    expect(isRetryableGeminiApiError(new ApiError({ status: 401, message: "unauthorized" }))).toBe(false);
    expect(isRetryableGeminiApiError(new ApiError({ status: 403, message: "forbidden" }))).toBe(false);
  });
});

describe("geminiThinkingLevel and pricing", () => {
  it("maps SUMMARY_EFFORT onto Gemini 4 thinking levels", () => {
    expect(geminiThinkingLevel("low")).toBe(ThinkingLevel.LOW);
    expect(geminiThinkingLevel("medium")).toBe(ThinkingLevel.MEDIUM);
    expect(geminiThinkingLevel("high")).toBe(ThinkingLevel.HIGH);
    expect(geminiThinkingLevel("xhigh")).toBe(ThinkingLevel.XHIGH);
    expect(geminiThinkingLevel("max")).toBe(ThinkingLevel.XHIGH);
  });

  it("estimates cost for Gemini 4 Neon and Hydrogen", () => {
    expect(estimateCostUsd("gemini-4-neon", 2_000, 500)).toBeCloseTo((2_000 * 3 + 500 * 15) / 1e6, 8);
    expect(estimateCostUsd("gemini-4-hydrogen", 2_000, 500)).toBeCloseTo((2_000 * 1.5 + 500 * 7.5) / 1e6, 8);
  });
});

describe("summarizeArticle with Gemini", () => {
  const savedKey = process.env.GEMINI_API_KEY;

  afterEach(() => {
    setGeminiClient(undefined);
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });

  const sampleArticle = {
    title: "Orchards",
    siteName: "Riverside Ledger",
    url: "https://example.com/orchards",
    author: null,
    publishedAt: null,
    text: "Community orchards are returning to public land. ".repeat(40),
  };

  function streamOf(chunks: Partial<GenerateContentResponse>[], failWith?: Error) {
    return {
      models: {
        async generateContentStream() {
          return (async function* () {
            for (const chunk of chunks) yield chunk as GenerateContentResponse;
            if (failWith) throw failWith;
          })();
        },
      },
    } as unknown as GoogleGenAI;
  }

  it("fails immediately without retrying when GEMINI_API_KEY is missing", async () => {
    delete process.env.GEMINI_API_KEY;
    await expect(
      summarizeArticle({ model: "gemini-4-neon", article: sampleArticle, existingTags: [], onAnswer: async () => {} }),
    ).rejects.toMatchObject({
      retryable: false,
      storedMessage: { key: "summary.apiKeyRejected", values: { variable: "GEMINI_API_KEY", vercel: "Vercel" } },
    });
  });

  it("counts thought tokens in output tokens, strips models/ prefix and falls back to requested model price", async () => {
    const usages: ModelUsage[] = [];
    const json = JSON.stringify({ language: "en", tldr: "Orchards return.", key_points: ["One.", "Two.", "Three."], suggested_tags: ["orchards"] });
    setGeminiClient(
      streamOf([
        { modelVersion: "models/gemini-4-neon-001", text: json.slice(0, 20) },
        {
          modelVersion: "models/gemini-4-neon-001",
          text: json.slice(20),
          candidates: [{ finishReason: FinishReason.STOP }],
          usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 150, thoughtsTokenCount: 50 },
        },
      ]),
    );
    const result = await summarizeArticle({
      model: "gemini-4-neon",
      article: sampleArticle,
      existingTags: [],
      onAnswer: async (usage) => {
        usages.push(usage);
      },
    });
    expect(result).toMatchObject({
      model: "gemini-4-neon",
      servedModel: "gemini-4-neon-001",
      inputTokens: 1_000,
      outputTokens: 200,
      stopReason: FinishReason.STOP,
      tldr: "Orchards return.",
      keyPoints: ["One.", "Two.", "Three."],
      suggestedTags: ["orchards"],
    });
    expect(result.costUsd).toBeCloseTo((1_000 * 3 + 200 * 15) / 1e6, 8);
    expect(usages).toHaveLength(1);
  });

  it("reports safety blocks, max_tokens cutoffs and partial stream usage", async () => {
    setGeminiClient(
      streamOf([{ promptFeedback: { blockReason: BlockedReason.SAFETY }, usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 0 } }]),
    );
    const blockedUsages: ModelUsage[] = [];
    await expect(
      summarizeArticle({
        model: "gemini-4-hydrogen",
        article: sampleArticle,
        existingTags: [],
        onAnswer: async (u) => {
          blockedUsages.push(u);
        },
      }),
    ).rejects.toMatchObject({ retryable: false, stopReason: BlockedReason.SAFETY, storedMessage: { key: "summary.declined" } });
    expect(blockedUsages).toHaveLength(1);

    setGeminiClient(
      streamOf([{ text: "{\"tldr\":", candidates: [{ finishReason: FinishReason.MAX_TOKENS }], usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 400 } }]),
    );
    await expect(
      summarizeArticle({ model: "gemini-4-hydrogen", article: sampleArticle, existingTags: [], onAnswer: async () => {} }),
    ).rejects.toMatchObject({ retryable: false, stopReason: FinishReason.MAX_TOKENS, storedMessage: { key: "summary.cutOff" } });

    const partialUsages: ModelUsage[] = [];
    setGeminiClient(
      streamOf(
        [{ text: "{", usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 10, thoughtsTokenCount: 5 } }],
        new ApiError({ status: 503, message: geminiBody(503, "Overloaded", "UNAVAILABLE") }),
      ),
    );
    const err = await summarizeArticle({
      model: "gemini-4-hydrogen",
      article: sampleArticle,
      existingTags: [],
      onAnswer: async (u) => {
        partialUsages.push(u);
      },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(SummaryError);
    expect(err).toMatchObject({ retryable: true });
    expect(partialUsages).toMatchObject([{ inputTokens: 600, outputTokens: 15 }]);
  });

  it("transcribes a YouTube URL via Gemini TRANSCRIPT layer and optionally falls back to AUDIO", async () => {
    delete process.env.GEMINI_API_KEY;
    expect(
      await transcribeYoutubeWithGemini({
        videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        onAnswer: async () => {},
      }),
    ).toBeNull();

    const layers: unknown[] = [];
    const usages: ModelUsage[] = [];
    const fake = {
      models: {
        generateContentStream: async (req: { contents: Array<{ parts: Array<{ videoMetadata?: { contentLayers?: unknown } }> }> }) => {
          const layer = req.contents[0]?.parts[0]?.videoMetadata?.contentLayers;
          layers.push(layer);
          const payload =
            layers.length === 1
              ? JSON.stringify({ language: "", segments: [] })
              : JSON.stringify({ language: "en", segments: [{ startSec: 5, text: "Hello from audio." }] });
          async function* iter() {
            yield {
              modelVersion: `models/${YOUTUBE_TRANSCRIBE_MODEL}`,
              text: payload,
              candidates: [{ finishReason: FinishReason.STOP }],
              usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 40, thoughtsTokenCount: 10 },
            };
          }
          return iter();
        },
      },
    } as unknown as GoogleGenAI;
    setGeminiClient(fake);

    const result = await transcribeYoutubeWithGemini({
      videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      allowAudioFallback: true,
      onAnswer: async (usage) => {
        usages.push(usage);
      },
    });
    expect(layers).toEqual([["TRANSCRIPT"], ["AUDIO"]]);
    expect(result).toEqual({ language: "en", captions: [{ startSec: 5, text: "Hello from audio." }] });
    expect(usages).toHaveLength(2);
    expect(usages[0]).toMatchObject({ inputTokens: 200, outputTokens: 50 });
  });

  it("routes newly discovered Gemini and Claude models dynamically and honors DB price overrides", async () => {
    // Gemini Helium (not in static MODEL_INFO) should route to Gemini and compute cost.
    setGeminiClient(
      streamOf([
        {
          modelVersion: "models/gemini-helium",
          text: JSON.stringify({ tldr: "Helium summary", key_points: ["Fast", "Cheap"], suggested_tags: ["ai"] }),
          candidates: [{ finishReason: FinishReason.STOP }],
          usageMetadata: { promptTokenCount: 2_000, candidatesTokenCount: 400, thoughtsTokenCount: 100 },
        },
      ]),
    );
    const heliumResult = await summarizeArticle({
      model: "gemini-helium",
      article: sampleArticle,
      existingTags: [],
      onAnswer: async () => {},
    });
    expect(heliumResult.tldr).toBe("Helium summary");
    expect(heliumResult.costUsd).toBeCloseTo((2_000 * 1.5 + 500 * 7.5) / 1e6, 8);

    // Custom DB price override should win over the static pricing table.
    setGeminiClient(
      streamOf([
        {
          modelVersion: "models/gemini-helium",
          text: JSON.stringify({ tldr: "Custom price", key_points: ["One"], suggested_tags: [] }),
          candidates: [{ finishReason: FinishReason.STOP }],
          usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 1_000 },
        },
      ]),
    );
    const customPriceResult = await summarizeArticle({
      model: "gemini-helium",
      price: { input: 2, output: 10 },
      article: sampleArticle,
      existingTags: [],
      onAnswer: async () => {},
    });
    expect(customPriceResult.costUsd).toBeCloseTo((1_000 * 2 + 1_000 * 10) / 1e6, 8);

    // Newly discovered Claude model (claude-opus-5-6) should route to Anthropic without crashing on MODEL_INFO.
    const seenParams: Array<Record<string, unknown>> = [];
    setAnthropicClient({
      beta: {
        messages: {
          stream: (params: Record<string, unknown>) => {
            seenParams.push(params);
            return {
              finalMessage: async () => ({
                model: "claude-opus-5-6",
                stop_reason: "end_turn",
                content: [{ type: "text", text: JSON.stringify({ tldr: "Opus 5.6 summary", key_points: ["Point"], suggested_tags: [] }) }],
                usage: { input_tokens: 1_000, output_tokens: 500 },
              }),
            };
          },
        },
      },
    } as unknown as Anthropic);
    try {
      const claudeResult = await summarizeArticle({
        model: "claude-opus-5-6",
        serverFallback: true,
        price: { input: 4, output: 20 },
        article: sampleArticle,
        existingTags: [],
        onAnswer: async () => {},
      });
      expect(claudeResult.tldr).toBe("Opus 5.6 summary");
      expect(claudeResult.costUsd).toBeCloseTo((1_000 * 4 + 500 * 20) / 1e6, 8);
      expect(seenParams[0]).toMatchObject({ model: "claude-opus-5-6", fallbacks: "default" });
    } finally {
      setAnthropicClient(undefined);
    }

    // Curated pricing handles scheduled Gemini 3.8 Flash date rollover and dated Claude snapshots.
    expect(lookupKnownModelPrice("gemini-3.8-flash", new Date("2026-12-31T23:59:59Z"))).toEqual({ input: 0.75, output: 3.75 });
    expect(lookupKnownModelPrice("gemini-3.8-flash", new Date("2027-01-01T00:00:00Z"))).toEqual({ input: 1.5, output: 7.5 });
    expect(lookupKnownModelPrice("claude-opus-4-5-20251101")).toEqual({ input: 5, output: 25 });
  });
});
