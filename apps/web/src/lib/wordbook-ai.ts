import { z } from "zod";
import type { Db } from "@/db";
import type { WordbookEntry } from "@/db/schema";
import { getAllowance } from "@/lib/allowance";
import { getCatalogModelRuntime } from "@/lib/model-catalog";
import { getSettings } from "@/lib/settings";
import { QA_FAILURES } from "@/lib/summarize/shared";
import { askModel, streamModelText } from "@/lib/summarize/summarize";
import { recordUsage } from "@/lib/usage";
import { findWordbookEntryByTerm, listWordbookEntries } from "./wordbook";
import { SECOND_LANGUAGES, type WordbookPrefs } from "./wordbook-prefs";

export const MAX_WORDBOOK_QUERY_CHARS = 500;

const LOOKUP_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["kind"],
  properties: {
    kind: { type: "string", enum: ["word", "question"] },
    // When kind === "word":
    term: { type: "string" },
    ipa_us: { type: "string" },
    ipa_uk: { type: "string" },
    respelling: { type: "string" },
    register: { type: "string" },
    meaning: { type: "string" },
    second_lang_gloss: { type: "string" },
    second_lang_note: { type: "string" },
    examples: { type: "array", items: { type: "string" } },
    contrast: { type: "string" },
    collocations: { type: "array", items: { type: "string" } },
    tags: { type: "array", items: { type: "string" } },
    // When kind === "question":
    answer: { type: "string" },
    suggested_terms: { type: "array", items: { type: "string" } },
  },
};

const LookupOutput = z.object({
  kind: z.enum(["word", "question"]),
  term: z.string().optional(),
  ipa_us: z.string().optional(),
  ipa_uk: z.string().optional(),
  respelling: z.string().optional(),
  register: z.string().optional(),
  meaning: z.string().optional(),
  second_lang_gloss: z.string().optional(),
  second_lang_note: z.string().optional(),
  examples: z.array(z.string()).optional(),
  contrast: z.string().optional(),
  collocations: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  answer: z.string().optional(),
  suggested_terms: z.array(z.string()).optional(),
});

export type WordLookupResult =
  | {
      kind: "word";
      term: string;
      ipaUs: string | null;
      ipaUk: string | null;
      respelling: string | null;
      register: string | null;
      meaning: string;
      secondLangGloss: string | null;
      secondLangNote: string | null;
      secondLang: string | null;
      examples: string[];
      contrast: string | null;
      collocations: string[];
      tags: string[];
      existingId: string | null;
      existingLookupCount: number | null;
    }
  | {
      kind: "question";
      query: string;
      answer: string;
      suggestedTerms: string[];
    };

function secondLanguageName(prefs: WordbookPrefs): string | null {
  if (!prefs.secondLangEnabled) return null;
  return SECOND_LANGUAGES.find((l) => l.code === prefs.secondLang)?.label ?? "Chinese (Simplified)";
}

function buildLookupSystemPrompt(secondLangLabel: string | null, forceWord: boolean): string {
  const secondLangInstruction = secondLangLabel
    ? `Always explain in clear, natural English FIRST (in "meaning"), and also include:
- "second_lang_gloss": a short, idiomatic equivalent in ${secondLangLabel} (e.g., for "spinoff" -> "衍生剧 / 衍生产品", concise and natural, never a stiff literal translation).
- "second_lang_note": optional 1-sentence nuance or usage tip in ${secondLangLabel} ONLY when it genuinely clarifies usage.`
    : `Explain in clear, natural English only. Leave "second_lang_gloss" and "second_lang_note" empty.`;

  return `You are a smart, concise English dictionary and language coach inside a personal reading app.
Return ONLY valid JSON matching the schema.

${
  forceWord
    ? `The user highlighted a word or phrase while reading an article. ALWAYS return kind="word".`
    : `Decide whether the user's input is:
- kind="word": a word, idiom, phrasal verb, slang, or short phrase (even with a brief context hint like "tv show spinoff" -> extract canonical term "spinoff" and tailor the meaning to TV shows).
- kind="question": a question comparing terms, asking how to say something, or asking about grammar/nuance (e.g. "difference between spinoff and reboot", "how to say 衍生剧 in English").`
}

For kind="word":
- "term": the clean canonical English word or expression.
- "ipa_us" and "ipa_uk": IPA pronunciation (e.g., "/ˈspɪn.ɑːf/", "/ˈspɪn.ɒf/") for single or compound words; leave empty for long multi-word idioms.
- "respelling": plain-English stressed syllable respelling (e.g., "SPIN-off", "yoo-BIK-wih-tuhs") when pronunciation helps; leave empty for simple multi-word idioms.
- "register": brief at-a-glance usage label combining frequency & tone (e.g., "widely used · casual", "widely used · workplace", "formal · mostly written", "dated · passive recognition", "slang · casual only").
- "meaning": 1–3 crisp sentences in plain English explaining (a) what it means (tailored to the provided context if any) and (b) practical usage advice: whether it's still widely used today, whether it's too formal/bookish or too casual/slang for everyday conversation, or if it's mainly worth recognizing passively rather than actively using.
- ${secondLangInstruction}
- "examples": 2 natural, everyday English sentences using the expression.
- "contrast": optional 1-line comparison with commonly confused words (e.g., "vs. sequel (continues the main story) · vs. reboot (restarts from scratch)") — omit if not helpful.
- "collocations": 1–3 common usage patterns (e.g., "a spinoff of …", "spin off a division").
- "tags": 1–3 short lowercase topic or usage tags (no # prefix, e.g., "business", "tv-film", "idiom", "phrasal-verb", "everyday", "tech"), preferring existing tags when relevant. NEVER use grammatical part-of-speech tags like "noun", "verb", "adjective", or "adverb".

For kind="question":
- "answer": a concise, direct, helpful answer (2–4 sentences, clear English${secondLangLabel ? `, with brief ${secondLangLabel} glosses in parentheses where helpful` : ""}).
- "suggested_terms": 1–4 key English words/phrases from the answer that the user might want to save to their Wordbook.`;
}

function cleanOptional(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export async function lookupWordOrQuestion(
  db: Db,
  {
    userId,
    query,
    contextSentence,
    articleTitle,
    articleId,
    prefs,
    forceWord = false,
  }: {
    userId: string;
    query: string;
    contextSentence?: string | null;
    articleTitle?: string | null;
    articleId?: string | null;
    prefs: WordbookPrefs;
    forceWord?: boolean;
  },
): Promise<WordLookupResult> {
  const trimmed = query.trim().slice(0, MAX_WORDBOOK_QUERY_CHARS);
  if (!trimmed) {
    throw new Error("Please enter a word, phrase, or question.");
  }

  const allowance = await getAllowance(db, userId);
  if (allowance.reached) {
    throw new Error("Monthly AI allowance reached. Please try again after renewal.");
  }

  // Collect user's existing tags to encourage consistent tagging.
  const entries = await listWordbookEntries(db, userId);
  const tagSet = new Set<string>();
  for (const e of entries) {
    for (const tag of e.tags ?? []) tagSet.add(tag);
  }
  const existingTags = [...tagSet].slice(0, 25);

  const lines = [`Input: ${trimmed}`];
  if (contextSentence?.trim()) {
    lines.push(`Context sentence: ${contextSentence.trim().slice(0, 600)}`);
  }
  if (articleTitle?.trim()) {
    lines.push(`Source article: ${articleTitle.trim().slice(0, 200)}`);
  }
  if (existingTags.length > 0) {
    lines.push(`User's existing tags: ${existingTags.join(", ")}`);
  }

  const { wordbookModel: model } = await getSettings(db, userId);
  const runtime = await getCatalogModelRuntime(db, model);
  const secondLangLabel = secondLanguageName(prefs);

  const answer = await askModel({
    model,
    provider: runtime?.provider,
    serverFallback: runtime?.serverFallback,
    price: runtime?.price,
    system: buildLookupSystemPrompt(secondLangLabel, forceWord),
    user: lines.join("\n"),
    schema: LOOKUP_JSON_SCHEMA,
    failures: QA_FAILURES,
    onAnswer: async (usage) => {
      await recordUsage(
        db,
        {
          userId,
          articleId: articleId ?? null,
          summaryId: null,
          kind: "qa",
          language: prefs.secondLangEnabled ? prefs.secondLang : null,
          model,
        },
        usage,
      );
    },
  });

  const parsed = LookupOutput.safeParse(answer.json);
  if (!parsed.success) {
    throw new Error("Could not parse AI lookup response.");
  }

  const data = parsed.data;
  if (data.kind === "question" && !forceWord) {
    return {
      kind: "question",
      query: trimmed,
      answer: data.answer?.trim() || "No answer returned.",
      suggestedTerms: (data.suggested_terms ?? [])
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4),
    };
  }

  const term = cleanOptional(data.term) ?? trimmed;
  const meaning = cleanOptional(data.meaning) ?? cleanOptional(data.answer) ?? `Meaning of "${term}".`;
  const existing = await findWordbookEntryByTerm(db, userId, term);

  return {
    kind: "word",
    term,
    ipaUs: cleanOptional(data.ipa_us),
    ipaUk: cleanOptional(data.ipa_uk),
    respelling: cleanOptional(data.respelling),
    register: cleanOptional(data.register),
    meaning,
    secondLangGloss: prefs.secondLangEnabled ? cleanOptional(data.second_lang_gloss) : null,
    secondLangNote: prefs.secondLangEnabled ? cleanOptional(data.second_lang_note) : null,
    secondLang: prefs.secondLangEnabled ? prefs.secondLang : null,
    examples: (data.examples ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 3),
    contrast: cleanOptional(data.contrast),
    collocations: (data.collocations ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 4),
    tags: (data.tags ?? [])
      .map((s) => s.trim().replace(/^#/, "").toLowerCase())
      .filter(Boolean)
      .slice(0, 3),
    existingId: existing?.id ?? null,
    existingLookupCount: existing?.lookupCount ?? null,
  };
}

export async function askWordFollowUp(
  db: Db,
  {
    userId,
    word,
    question,
    prefs,
  }: {
    userId: string;
    word: WordbookEntry;
    question: string;
    prefs: WordbookPrefs;
  },
): Promise<string> {
  const trimmed = question.trim().slice(0, MAX_WORDBOOK_QUERY_CHARS);
  if (!trimmed) {
    throw new Error("Please enter a question.");
  }

  const allowance = await getAllowance(db, userId);
  if (allowance.reached) {
    throw new Error("Monthly AI allowance reached. Please try again after renewal.");
  }

  const secondLangLabel = secondLanguageName(prefs);
  const system = `You are a concise, friendly English language coach answering a follow-up question about a word or expression saved in the user's Wordbook.
Keep answers practical, direct, and under 120 words unless more detail is explicitly asked.${
    secondLangLabel ? ` Include brief ${secondLangLabel} clarifications when helpful.` : ""
  }`;

  const contextLines = [
    `Term: ${word.term}`,
    `Meaning: ${word.meaning}`,
    word.secondLangGloss ? `2nd-language gloss: ${word.secondLangGloss}` : "",
    word.contextSentence ? `Original context: ${word.contextSentence}` : "",
    word.note ? `User's note: ${word.note}` : "",
    `\nUser's follow-up question: ${trimmed}`,
  ].filter(Boolean);

  const { wordbookModel: model } = await getSettings(db, userId);
  const runtime = await getCatalogModelRuntime(db, model);
  const result = await streamModelText({
    model,
    provider: runtime?.provider,
    serverFallback: runtime?.serverFallback,
    price: runtime?.price,
    system,
    messages: [{ role: "user", content: contextLines.join("\n") }],
    effort: "low",
    failures: QA_FAILURES,
    onDelta: () => {},
    onAnswer: async (usage) => {
      await recordUsage(
        db,
        {
          userId,
          articleId: word.articleId ?? null,
          summaryId: null,
          kind: "qa",
          language: prefs.secondLangEnabled ? prefs.secondLang : null,
          model,
        },
        usage,
      );
    },
  });

  return result.text;
}

export async function askReaderSelection(
  db: Db,
  {
    userId,
    articleId,
    articleTitle,
    selection,
    contextSentence,
    question,
    prefs,
  }: {
    userId: string;
    articleId?: string | null;
    articleTitle?: string | null;
    selection: string;
    contextSentence?: string | null;
    question: string;
    prefs: WordbookPrefs;
  },
): Promise<string> {
  const trimmedQuestion = question.trim().slice(0, MAX_WORDBOOK_QUERY_CHARS);
  const trimmedSelection = selection.trim().slice(0, 600);
  if (!trimmedQuestion || !trimmedSelection) {
    throw new Error("Selection and question are required.");
  }

  const allowance = await getAllowance(db, userId);
  if (allowance.reached) {
    throw new Error("Monthly AI allowance reached. Please try again after renewal.");
  }

  const secondLangLabel = secondLanguageName(prefs);
  const system = `You are a concise reading assistant helping the user understand a selected phrase or sentence.
Answer clearly in plain English (2–4 sentences)${
    secondLangLabel ? `, and add a brief ${secondLangLabel} clarification when it helps make the meaning click immediately` : ""
  }.`;

  const lines = [
    articleTitle?.trim() ? `Article: ${articleTitle.trim()}` : "",
    `Selected text: "${trimmedSelection}"`,
    contextSentence?.trim() ? `Surrounding context: "${contextSentence.trim().slice(0, 700)}"` : "",
    `\nQuestion: ${trimmedQuestion}`,
  ].filter(Boolean);

  const { wordbookModel: model } = await getSettings(db, userId);
  const runtime = await getCatalogModelRuntime(db, model);
  const result = await streamModelText({
    model,
    provider: runtime?.provider,
    serverFallback: runtime?.serverFallback,
    price: runtime?.price,
    system,
    messages: [{ role: "user", content: lines.join("\n") }],
    effort: "low",
    failures: QA_FAILURES,
    onDelta: () => {},
    onAnswer: async (usage) => {
      await recordUsage(
        db,
        {
          userId,
          articleId: articleId ?? null,
          summaryId: null,
          kind: "qa",
          language: prefs.secondLangEnabled ? prefs.secondLang : null,
          model,
        },
        usage,
      );
    },
  });

  return result.text;
}
