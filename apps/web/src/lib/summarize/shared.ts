import { envInt, envString } from "@/config/env";
import type { ModelPrice, ModelProvider } from "@/config/models";
import type { StoredMessage } from "@/i18n/stored-message";
import type { ErrorKey } from "@/lib/error-message";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** Summaries are short, simple output; low effort keeps them fast and cheap. */
export function summaryEffort(): Effort {
  const value = envString("SUMMARY_EFFORT", "low") as Effort;
  return EFFORTS.includes(value) ? value : "low";
}

/** Generous: about 50K tokens of English. Longer articles are marked partial. */
export function maxInputChars(): number {
  return envInt("SUMMARY_MAX_INPUT_CHARS", 200_000);
}

// Room for thinking as well as the JSON reply.
export const MAX_TOKENS = 16_000;
// Interactive Q&A answers stay concise while still leaving headroom for low thinking.
export const QA_MAX_TOKENS = 4_096;

// The SDK's own timeout stops counting once a streamed response starts, so
// each call also gets an overall limit. It keeps one attempt inside a
// 300-second serverless function, after the page download.
export function callTimeoutMs(): number {
  return envInt("SUMMARY_TIMEOUT_MS", 150_000);
}

/** Interactive Q&A fits inside its 60-second streaming route budget. */
export function qaTimeoutMs(): number {
  return envInt("QA_TIMEOUT_MS", 55_000);
}

// The reader, the lists and Compare show the error, so it stays short.
export const MAX_ERROR_DETAIL = 300;

/** A summary or translation attempt that failed. `retryable` says whether a later try may work. */
export class SummaryError extends Error {
  constructor(
    /** What went wrong, as a message in the Errors namespace. */
    readonly storedMessage: StoredMessage,
    readonly retryable: boolean,
    readonly stopReason: string | null = null,
  ) {
    super(storedMessage.key);
    this.name = "SummaryError";
  }
}

/** The messages for each way a request can fail, so they can name what was being done. */
export interface FailureMessages {
  declined: ErrorKey;
  declinedCategory: ErrorKey;
  cutOff: ErrorKey;
  tooLong: ErrorKey;
  empty: ErrorKey;
  badFormat: ErrorKey;
  apiKeyRejected: ErrorKey;
  apiKeyRejectedWithDetail: ErrorKey;
}

export const SUMMARY_FAILURES: FailureMessages = {
  declined: "summary.declined",
  declinedCategory: "summary.declinedCategory",
  cutOff: "summary.cutOff",
  tooLong: "summary.tooLong",
  empty: "summary.empty",
  badFormat: "summary.badFormat",
  apiKeyRejected: "summary.apiKeyRejected",
  apiKeyRejectedWithDetail: "summary.apiKeyRejectedWithDetail",
};

export const QA_FAILURES: FailureMessages = {
  declined: "qa.declined",
  declinedCategory: "qa.declinedCategory",
  cutOff: "qa.cutOff",
  tooLong: "qa.tooLong",
  empty: "qa.empty",
  badFormat: "qa.empty",
  apiKeyRejected: "qa.apiKeyRejected",
  apiKeyRejectedWithDetail: "qa.apiKeyRejectedWithDetail",
};

export interface ModelRuntimeOptions {
  /** Provider override from the DB catalog (`ai_models.provider`). */
  provider?: ModelProvider;
  /** Server-side refusal fallback override from the DB catalog (`ai_models.server_fallback`). */
  serverFallback?: boolean;
  /** Pricing override from the DB catalog (`ai_models.*_price_usd`). */
  price?: ModelPrice | null;
}

export interface ModelRequest extends ModelRuntimeOptions {
  model: string;
  system: string;
  user: string;
  /** The JSON schema the answer must follow. */
  schema: Record<string, unknown>;
  failures: FailureMessages;
  /**
   * Called with what each answer used, before it is checked, so a refused or
   * unusable answer counts too, and with what a stream used before it broke
   * off (a time-out, an error mid-answer). Not called when the request got no
   * answer at all.
   */
  onAnswer: (usage: ModelUsage) => Promise<void>;
}

/** What one answer from an AI model used. */
export interface ModelUsage {
  servedModel: string;
  effort: Effort;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  durationMs: number;
  stopReason: string | null;
}

export interface ModelAnswer extends ModelUsage {
  /** The answer's JSON, not yet checked beyond the schema. */
  json: unknown;
}

export interface TextStreamMessage {
  role: "user" | "assistant";
  content: string;
}

export interface TextStreamRequest extends ModelRuntimeOptions {
  model: string;
  system: string;
  messages: TextStreamMessage[];
  maxTokens?: number;
  effort?: Effort;
  signal?: AbortSignal;
  failures: FailureMessages;
  onDelta: (chunk: string) => void;
  onAnswer: (usage: ModelUsage) => Promise<void>;
}

export interface TextStreamAnswer extends ModelUsage {
  text: string;
}
