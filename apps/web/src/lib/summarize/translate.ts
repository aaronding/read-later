import { z } from "zod";
import { errorMessage } from "@/lib/error-message";
import type { TranslationLanguage } from "./languages";
import type { ModelRuntimeOptions } from "./shared";
import { SummaryError, askModel, type FailureMessages, type ModelAnswer, type ModelRequest } from "./summarize";
import {
  TRANSLATION_JSON_SCHEMA,
  TRANSLATION_SYSTEM_PROMPT,
  buildTranslationMessage,
  type SummaryToTranslate,
} from "./translation-prompt";

const TranslationOutput = z.object({
  tldr: z.string().trim().min(1),
  key_points: z.array(z.string().trim().min(1)),
});

const TRANSLATION_FAILURES: FailureMessages = {
  declined: "translation.declined",
  declinedCategory: "translation.declinedCategory",
  cutOff: "translation.cutOff",
  tooLong: "translation.tooLong",
  empty: "translation.empty",
  badFormat: "translation.badFormat",
  apiKeyRejected: "translation.apiKeyRejected",
  apiKeyRejectedWithDetail: "translation.apiKeyRejectedWithDetail",
};

export interface TranslationResult extends Omit<ModelAnswer, "json"> {
  tldr: string;
  keyPoints: string[];
}

export interface TranslateInput extends ModelRuntimeOptions {
  /** The model that wrote the summary, which translates it too. */
  model: string;
  summary: SummaryToTranslate;
  target: TranslationLanguage;
  onAnswer: ModelRequest["onAnswer"];
}

export async function translateSummary({
  model,
  provider,
  serverFallback,
  price,
  summary,
  target,
  onAnswer,
}: TranslateInput): Promise<TranslationResult> {
  const { json, ...call } = await askModel({
    model,
    provider,
    serverFallback,
    price,
    system: TRANSLATION_SYSTEM_PROMPT,
    user: buildTranslationMessage(summary, target),
    schema: TRANSLATION_JSON_SCHEMA,
    failures: TRANSLATION_FAILURES,
    onAnswer,
  });
  const parsed = TranslationOutput.safeParse(json);
  // A point missing or added would no longer line up with the original's.
  if (!parsed.success || parsed.data.key_points.length !== summary.keyPoints.length) {
    throw new SummaryError(errorMessage("translation.badFormat"), true, call.stopReason);
  }
  return { ...call, tldr: parsed.data.tldr, keyPoints: parsed.data.key_points };
}
