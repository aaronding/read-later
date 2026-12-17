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

interface Price {
  input: number;
  output: number;
  /** Haiku 5.5 charges more when the prompt is over 100K tokens. */
  longPrompt?: { overInputTokens: number; input: number; output: number };
}

const PRICES: Record<string, Price> = {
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
 * The highest known price, for answers whose own price isn't known, so a
 * limit never counts them as free.
 */
export const HIGHEST_PRICE = {
  input: Math.max(...Object.values(PRICES).map((price) => Math.max(price.input, price.longPrompt?.input ?? 0))),
  output: Math.max(...Object.values(PRICES).map((price) => Math.max(price.output, price.longPrompt?.output ?? 0))),
};

/** Estimated cost in dollars, or null for a model without a known price. */
export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const price = PRICES[model];
  if (!price) return null;
  const rate = price.longPrompt && inputTokens > price.longPrompt.overInputTokens ? price.longPrompt : price;
  return (inputTokens * rate.input + outputTokens * rate.output) / 1_000_000;
}
