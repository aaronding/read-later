import { envString } from "./env";

export type ModelProvider = "anthropic" | "google";

export const PROVIDER_LABELS: Record<ModelProvider, string> = {
  anthropic: "Anthropic",
  google: "Google",
};

// The models the owner wants to compare. Model IDs are exact; never add date
// suffixes.
export const SUMMARY_MODELS = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "gemini-4-neon",
  "gemini-4-hydrogen",
] as const;
export type SummaryModel = (typeof SUMMARY_MODELS)[number];

export interface ModelInfo {
  provider: ModelProvider;
  label: string;
  shortLabel: string;
  /**
   * Opus 5.5 and Sonnet 5.5 support server-side refusal fallback
   * (`fallbacks: "default"`); Haiku 5.5 and Gemini models do not, and a
   * fallback list on Haiku is a 400.
   */
  serverFallback: boolean;
}

export const MODEL_INFO: Record<SummaryModel, ModelInfo> = {
  "claude-opus-5-5": { provider: "anthropic", label: "Claude Opus 5.5", shortLabel: "Opus", serverFallback: true },
  "claude-sonnet-5-5": { provider: "anthropic", label: "Claude Sonnet 5.5", shortLabel: "Sonnet", serverFallback: true },
  "claude-haiku-5-5": { provider: "anthropic", label: "Claude Haiku 5.5", shortLabel: "Haiku", serverFallback: false },
  "gemini-4-neon": { provider: "google", label: "Gemini 4 Neon", shortLabel: "Neon", serverFallback: false },
  "gemini-4-hydrogen": { provider: "google", label: "Gemini 4 Hydrogen", shortLabel: "Hydrogen", serverFallback: false },
};

export function isSummaryModel(value: unknown): value is SummaryModel {
  return typeof value === "string" && (SUMMARY_MODELS as readonly string[]).includes(value);
}

/** Gemini models (used for YouTube transcription, which relies on Gemini's native video layer). */
export const GEMINI_MODELS = SUMMARY_MODELS.filter((m) => MODEL_INFO[m].provider === "google");

export function isGeminiModel(value: unknown): value is SummaryModel {
  return isSummaryModel(value) && MODEL_INFO[value].provider === "google";
}

/** True when this provider's API key is configured in the environment. */
export function isProviderConfigured(provider: ModelProvider): boolean {
  if (provider === "anthropic") return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function isModelConfigured(model: SummaryModel): boolean {
  return isProviderConfigured(MODEL_INFO[model].provider);
}

/** True when at least one AI provider key is set in the environment. */
export function anyProviderConfigured(): boolean {
  return isProviderConfigured("anthropic") || isProviderConfigured("google");
}

/**
 * Models whose provider has an API key set, or every model when no provider
 * key is set at all (local tests and fresh installs before keys are added).
 */
export function availableModels(): SummaryModel[] {
  if (!anyProviderConfigured()) return [...SUMMARY_MODELS];
  return SUMMARY_MODELS.filter(isModelConfigured);
}

/** The provider behind a model ID, including fallback or historical model names. */
export function modelProvider(model: string): ModelProvider | "other" {
  if (isSummaryModel(model)) return MODEL_INFO[model].provider;
  if (model.startsWith("claude-")) return "anthropic";
  if (model.startsWith("gemini-")) return "google";
  return "other";
}

/** The default for new users, until they pick one in Settings. */
export function initialDefaultModel(): SummaryModel {
  const fromEnv = envString("DEFAULT_SUMMARY_MODEL", "");
  if (isSummaryModel(fromEnv)) return fromEnv;
  if (anyProviderConfigured() && !isProviderConfigured("anthropic")) {
    return availableModels()[0] ?? "claude-sonnet-5-5";
  }
  return "claude-sonnet-5-5";
}

/**
 * The fast, low-cost model used for "Ask this article" Q&A: QA_MODEL when
 * set, otherwise Gemini 4 Hydrogen if Google is configured, else Claude Haiku 5.5.
 */
export function qaModel(): SummaryModel {
  const fromEnv = envString("QA_MODEL", "");
  if (isSummaryModel(fromEnv)) return fromEnv;
  if (isProviderConfigured("google")) return "gemini-4-hydrogen";
  return "claude-haiku-5-5";
}

export function modelLabel(model: string): string {
  return isSummaryModel(model) ? MODEL_INFO[model].label : model;
}

// ---------------------------------------------------------------------------
// Prices in US dollars per million tokens, from Anthropic's and Google's
// published rates (late 2026). Used to estimate what each summary cost.
// Models other than the ones above appear because a declined Claude request
// can be answered by a fallback model.
// ---------------------------------------------------------------------------

export interface ModelPrice {
  input: number;
  output: number;
  /** Optional higher rates when a prompt exceeds `overInputTokens`. */
  longPrompt?: { overInputTokens: number; input: number; output: number };
}

/**
 * Core built-in rates (USD per 1M tokens) used to compute `HIGHEST_PRICE`
 * for unpriced-answer allowance fallback.
 */
const PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, longPrompt: { overInputTokens: 100_000, input: 0.5, output: 2.5 } },
  "gemini-4-neon": { input: 3, output: 15 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
  // Possible Anthropic fallback models.
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-sonnet-5": { input: 2, output: 10 },
};

/**
 * Published standard-tier API rates (USD per 1M tokens) across Google Gemini
 * and Anthropic Claude models (December 2026). Used as a curated fallback when
 * syncing vendor catalogs or estimating costs for models not yet priced in DB.
 */
export const KNOWN_VENDOR_PRICES: Record<string, ModelPrice> = {
  ...PRICES,
  // Google Gemini Developer API (Paid Tier, Standard)
  "gemini-4-carbon": { input: 4, output: 20 },
  "gemini-4-argon": { input: 4, output: 20 },
  "gemini-helium": { input: 1.5, output: 7.5 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.1-pro-preview": { input: 2, output: 12, longPrompt: { overInputTokens: 200_000, input: 4, output: 18 } },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3-flash-preview": { input: 0.5, output: 3 },
  "gemini-2.5-pro": { input: 1.25, output: 10, longPrompt: { overInputTokens: 200_000, input: 2.5, output: 15 } },
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
  "gemini-live-1": { input: 0.75, output: 4.5 },
  // Anthropic Claude API (Standard)
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-mythos-5-2": { input: 8, output: 40 },
  "claude-fable-5-1": { input: 10, output: 50 },
  "claude-mythos-5-1": { input: 10, output: 50 },
  "claude-fable-5": { input: 10, output: 50 },
  "claude-mythos-5": { input: 10, output: 50 },
  "claude-opus-5-6": { input: 4, output: 20 },
  "claude-sonnet-5-6": { input: 2, output: 10 },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-opus-4-5": { input: 5, output: 25 },
  "claude-opus-4-1": { input: 15, output: 75 },
  "claude-opus-4": { input: 15, output: 75 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-sonnet-4-5": { input: 3, output: 15 },
  "claude-sonnet-4": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

/**
 * Gemini 3.6–3.8 Flash use introductory pricing ($0.75 / $3.75 per 1M) through
 * 2026-12-31 UTC and switch to $1.50 / $7.50 starting 2027-01-01 UTC.
 */
const GEMINI_FLASH_INTRO_MODELS = new Set(["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"]);
const GEMINI_FLASH_INTRO_END_MS = Date.UTC(2027, 0, 1);

/** Anthropic models known to support `fallbacks: "default"`. */
const SERVER_FALLBACK_MODELS = new Set([
  "claude-opus-5-5",
  "claude-opus-5-6",
  "claude-sonnet-5-5",
  "claude-sonnet-5-6",
  "claude-fable-5-2",
]);

/** Strips a provider prefix and optional date/release alias (`-20251101`, `-001`, `-latest`). */
export function modelIdCandidates(modelId: string): string[] {
  const clean = modelId.trim().replace(/^models\//, "").toLowerCase();
  if (!clean) return [];
  const candidates = [clean];
  const stripped = clean.replace(/-(?:\d{8}|\d{3}|latest)$/, "");
  if (stripped !== clean) candidates.push(stripped);
  return candidates;
}

/** Default server-side refusal fallback capability for a model ID. */
export function defaultServerFallback(modelId: string): boolean {
  return modelIdCandidates(modelId).some((id) => SERVER_FALLBACK_MODELS.has(id));
}

/** Looks up a published static rate for a model ID, handling dated snapshots and scheduled price dates. */
export function lookupKnownModelPrice(modelId: string, now: Date = new Date()): ModelPrice | null {
  for (const candidate of modelIdCandidates(modelId)) {
    if (GEMINI_FLASH_INTRO_MODELS.has(candidate)) {
      return now.getTime() >= GEMINI_FLASH_INTRO_END_MS
        ? { input: 1.5, output: 7.5 }
        : { input: 0.75, output: 3.75 };
    }
    const found = KNOWN_VENDOR_PRICES[candidate];
    if (found) return found;
  }
  return null;
}

/**
 * Published release dates (YYYY-MM-DD, UTC) for Google Gemini and Anthropic
 * Claude models. Used as fallback when a vendor API or live metadata feed does
 * not provide a release date.
 */
export const KNOWN_VENDOR_RELEASE_DATES: Record<string, string> = {
  // Google Gemini
  "gemini-helium": "2026-12-18",
  "gemini-4-neon": "2026-11-18",
  "gemini-4-hydrogen": "2026-11-12",
  "gemini-4-carbon": "2026-11-10",
  "gemini-4-argon": "2026-10-13",
  "gemini-3.8-live": "2026-09-24",
  "gemini-3.8-flash": "2026-09-02",
  "gemini-3.7-flash": "2026-08-13",
  "gemini-3.6-flash": "2026-07-21",
  "gemini-3.5-flash-lite": "2026-07-21",
  "gemini-3.5-flash": "2026-05-19",
  "gemini-3.1-flash-lite": "2026-05-07",
  "gemini-3.1-flash-lite-preview": "2026-03-03",
  "gemini-3.1-pro-preview": "2026-02-19",
  "gemini-3-flash-preview": "2025-12-17",
  "gemini-2.5-flash-lite": "2025-07-22",
  "gemini-2.5-pro": "2025-06-17",
  "gemini-2.5-flash": "2025-06-17",
  // Anthropic Claude
  "claude-opus-5-6": "2026-12-21",
  "claude-sonnet-5-6": "2026-12-21",
  "claude-fable-5-2": "2026-11-09",
  "claude-mythos-5-2": "2026-11-09",
  "claude-haiku-5-5": "2026-10-07",
  "claude-sonnet-5-5": "2026-09-28",
  "claude-opus-5-5": "2026-09-22",
  "claude-opus-4-5": "2025-11-01",
  "claude-haiku-4-5": "2025-10-01",
  "claude-sonnet-4-5": "2025-09-29",
  "claude-opus-4-1": "2025-08-05",
  "claude-opus-4": "2025-05-14",
  "claude-sonnet-4": "2025-05-14",
};

/** Parses an ISO date (`YYYY-MM-DD`) or RFC 3339 timestamp into a UTC Date. */
export function parseReleaseDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day) {
      return parsed;
    }
    return null;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Looks up a known release date or extracts a date stamp from the model ID. */
export function lookupKnownReleaseDate(modelId: string): Date | null {
  for (const candidate of modelIdCandidates(modelId)) {
    const known = KNOWN_VENDOR_RELEASE_DATES[candidate];
    if (known) return parseReleaseDate(known);
  }
  const clean = modelId.trim().replace(/^models\//, "").toLowerCase();
  const yyyymmdd = /-(\d{4})(\d{2})(\d{2})$/.exec(clean);
  if (yyyymmdd) {
    return parseReleaseDate(`${yyyymmdd[1]}-${yyyymmdd[2]}-${yyyymmdd[3]}`);
  }
  const mmYyyy = /-(\d{2})-(\d{4})$/.exec(clean);
  if (mmYyyy) {
    return parseReleaseDate(`${mmYyyy[2]}-${mmYyyy[1]}-01`);
  }
  return null;
}

/**
 * The highest known price, for answers whose own price isn't known, so a
 * limit never counts them as free.
 */
export const HIGHEST_PRICE = {
  input: Math.max(...Object.values(PRICES).map((price) => Math.max(price.input, price.longPrompt?.input ?? 0))),
  output: Math.max(...Object.values(PRICES).map((price) => Math.max(price.output, price.longPrompt?.output ?? 0))),
};

/** Estimated cost in dollars from a concrete ModelPrice. */
export function estimateCostFromPrice(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  const rate = price.longPrompt && inputTokens > price.longPrompt.overInputTokens ? price.longPrompt : price;
  return (inputTokens * rate.input + outputTokens * rate.output) / 1_000_000;
}

/** Estimated cost in dollars, or null for a model without a known price. */
export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  priceOverride?: ModelPrice | null,
): number | null {
  const price = priceOverride ?? lookupKnownModelPrice(model);
  if (!price) return null;
  return estimateCostFromPrice(price, inputTokens, outputTokens);
}
