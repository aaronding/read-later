import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import {
  userWordbookSettings,
  wordbookEntries,
  type WordStatus,
  type WordbookEntry,
} from "@/db/schema";
import {
  DEFAULT_WORDBOOK_PREFS,
  SECOND_LANGUAGES,
  type PhoneticFormat,
  type PronunciationAccent,
  type SecondLangCode,
  type WordbookPrefs,
} from "./wordbook-prefs";

export function normalizeTerm(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

const POS_TAGS = new Set([
  "noun",
  "verb",
  "adjective",
  "adverb",
  "adj",
  "adv",
  "pronoun",
  "preposition",
  "conjunction",
  "interjection",
  "determiner",
  "article",
]);

function normalizeStringList(
  items: string[] | undefined,
  max: number,
  options: { lowercase?: boolean; excludePos?: boolean } = {},
): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    let cleaned = item.trim().replace(/\s+/g, " ");
    if (options.lowercase) cleaned = cleaned.replace(/^#/, "").toLowerCase();
    const key = cleaned.toLowerCase();
    if (options.excludePos && POS_TAGS.has(key)) continue;
    if (cleaned && !seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
      if (out.length >= max) break;
    }
  }
  return out;
}

function isSecondLang(value: unknown): value is SecondLangCode {
  return typeof value === "string" && SECOND_LANGUAGES.some((l) => l.code === value);
}

function isAccent(value: unknown): value is PronunciationAccent {
  return value === "en-US" || value === "en-GB";
}

function isPhoneticFormat(value: unknown): value is PhoneticFormat {
  return value === "both" || value === "ipa" || value === "respelling" || value === "off";
}

export async function getWordbookSettings(db: Db, userId: string): Promise<WordbookPrefs> {
  const [row] = await db
    .select()
    .from(userWordbookSettings)
    .where(eq(userWordbookSettings.userId, userId))
    .limit(1);

  if (!row) return { ...DEFAULT_WORDBOOK_PREFS };
  return {
    secondLangEnabled: row.secondLangEnabled,
    secondLang: isSecondLang(row.secondLang) ? row.secondLang : DEFAULT_WORDBOOK_PREFS.secondLang,
    accent: isAccent(row.accent) ? row.accent : DEFAULT_WORDBOOK_PREFS.accent,
    phoneticFormat: isPhoneticFormat(row.phoneticFormat)
      ? row.phoneticFormat
      : DEFAULT_WORDBOOK_PREFS.phoneticFormat,
    autoSaveOnDefine: row.autoSaveOnDefine,
  };
}

export async function saveWordbookSettings(
  db: Db,
  userId: string,
  patch: Partial<WordbookPrefs>,
): Promise<WordbookPrefs> {
  const current = await getWordbookSettings(db, userId);
  const next: WordbookPrefs = {
    secondLangEnabled:
      typeof patch.secondLangEnabled === "boolean" ? patch.secondLangEnabled : current.secondLangEnabled,
    secondLang: isSecondLang(patch.secondLang) ? patch.secondLang : current.secondLang,
    accent: isAccent(patch.accent) ? patch.accent : current.accent,
    phoneticFormat: isPhoneticFormat(patch.phoneticFormat) ? patch.phoneticFormat : current.phoneticFormat,
    autoSaveOnDefine:
      typeof patch.autoSaveOnDefine === "boolean" ? patch.autoSaveOnDefine : current.autoSaveOnDefine,
  };

  await db
    .insert(userWordbookSettings)
    .values({ userId, ...next })
    .onConflictDoUpdate({
      target: userWordbookSettings.userId,
      set: next,
    });

  return next;
}

export async function listWordbookEntries(db: Db, userId: string): Promise<WordbookEntry[]> {
  return db
    .select()
    .from(wordbookEntries)
    .where(eq(wordbookEntries.userId, userId))
    .orderBy(desc(wordbookEntries.updatedAt), desc(wordbookEntries.createdAt));
}

export async function getWordbookEntry(
  db: Db,
  userId: string,
  id: string,
): Promise<WordbookEntry | null> {
  const [row] = await db
    .select()
    .from(wordbookEntries)
    .where(and(eq(wordbookEntries.id, id), eq(wordbookEntries.userId, userId)))
    .limit(1);
  return row ?? null;
}

export async function findWordbookEntryByTerm(
  db: Db,
  userId: string,
  term: string,
): Promise<WordbookEntry | null> {
  const normalized = normalizeTerm(term);
  if (!normalized) return null;
  const [row] = await db
    .select()
    .from(wordbookEntries)
    .where(and(eq(wordbookEntries.userId, userId), eq(wordbookEntries.normalizedTerm, normalized)))
    .limit(1);
  return row ?? null;
}

export interface SaveWordInput {
  term: string;
  ipaUs?: string | null;
  ipaUk?: string | null;
  respelling?: string | null;
  register?: string | null;
  meaning: string;
  secondLangGloss?: string | null;
  secondLangNote?: string | null;
  secondLang?: string | null;
  examples?: string[];
  contextSentence?: string | null;
  articleId?: string | null;
  sourceTitle?: string | null;
  sourceUrl?: string | null;
  contrast?: string | null;
  collocations?: string[];
  tags?: string[];
  note?: string;
}

/**
 * Inserts a new Wordbook entry or updates an existing one with the same
 * normalized term (bumping its lookup count and keeping existing personal notes).
 */
export async function saveWordbookEntry(
  db: Db,
  userId: string,
  input: SaveWordInput,
): Promise<{ entry: WordbookEntry; existed: boolean }> {
  const term = input.term.trim().replace(/\s+/g, " ").slice(0, 160);
  const normalizedTerm = normalizeTerm(term);
  if (!term || !normalizedTerm) {
    throw new Error("Term is required");
  }
  const meaning = input.meaning.trim().slice(0, 2000);
  if (!meaning) {
    throw new Error("Meaning is required");
  }

  const existing = await findWordbookEntryByTerm(db, userId, normalizedTerm);
  const examples = normalizeStringList(input.examples, 5);
  const collocations = normalizeStringList(input.collocations, 5);
  const tags = normalizeStringList(input.tags, 5, { lowercase: true, excludePos: true });

  if (existing) {
    const mergedTags = normalizeStringList([...(existing.tags ?? []), ...tags], 6, {
      lowercase: true,
      excludePos: true,
    });
    const [updated] = await db
      .update(wordbookEntries)
      .set({
        lookupCount: sql`${wordbookEntries.lookupCount} + 1`,
        ipaUs: input.ipaUs?.trim() || existing.ipaUs,
        ipaUk: input.ipaUk?.trim() || existing.ipaUk,
        respelling: input.respelling?.trim() || existing.respelling,
        register: input.register?.trim() || existing.register,
        meaning: meaning || existing.meaning,
        secondLangGloss: input.secondLangGloss?.trim() || existing.secondLangGloss,
        secondLangNote: input.secondLangNote?.trim() || existing.secondLangNote,
        secondLang: input.secondLang?.trim() || existing.secondLang,
        examples: examples.length > 0 ? examples : existing.examples,
        contextSentence: input.contextSentence?.trim() || existing.contextSentence,
        articleId: input.articleId ?? existing.articleId,
        sourceTitle: input.sourceTitle?.trim() || existing.sourceTitle,
        sourceUrl: input.sourceUrl?.trim() || existing.sourceUrl,
        contrast: input.contrast?.trim() || existing.contrast,
        collocations: collocations.length > 0 ? collocations : existing.collocations,
        tags: mergedTags,
        updatedAt: new Date(),
      })
      .where(and(eq(wordbookEntries.id, existing.id), eq(wordbookEntries.userId, userId)))
      .returning();
    return { entry: updated!, existed: true };
  }

  const [created] = await db
    .insert(wordbookEntries)
    .values({
      userId,
      term,
      normalizedTerm,
      ipaUs: input.ipaUs?.trim() || null,
      ipaUk: input.ipaUk?.trim() || null,
      respelling: input.respelling?.trim() || null,
      register: input.register?.trim() || null,
      meaning,
      secondLangGloss: input.secondLangGloss?.trim() || null,
      secondLangNote: input.secondLangNote?.trim() || null,
      secondLang: input.secondLang?.trim() || null,
      examples,
      contextSentence: input.contextSentence?.trim() || null,
      articleId: input.articleId ?? null,
      sourceTitle: input.sourceTitle?.trim() || null,
      sourceUrl: input.sourceUrl?.trim() || null,
      contrast: input.contrast?.trim() || null,
      collocations,
      tags,
      status: "learning",
      lookupCount: 1,
      note: (input.note ?? "").trim().slice(0, 4000),
    })
    .returning();

  return { entry: created!, existed: false };
}

export async function updateWordbookEntry(
  db: Db,
  userId: string,
  id: string,
  patch: {
    status?: WordStatus;
    note?: string;
    tags?: string[];
    reviewed?: boolean;
  },
): Promise<WordbookEntry | null> {
  const updates: Partial<typeof wordbookEntries.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.status === "learning" || patch.status === "known") {
    updates.status = patch.status;
  }
  if (typeof patch.note === "string") {
    updates.note = patch.note.trim().slice(0, 4000);
  }
  if (Array.isArray(patch.tags)) {
    updates.tags = normalizeStringList(patch.tags, 6, { lowercase: true, excludePos: true });
  }
  if (patch.reviewed) {
    updates.lastReviewedAt = new Date();
  }

  const [updated] = await db
    .update(wordbookEntries)
    .set(updates)
    .where(and(eq(wordbookEntries.id, id), eq(wordbookEntries.userId, userId)))
    .returning();

  return updated ?? null;
}

export async function deleteWordbookEntry(db: Db, userId: string, id: string): Promise<boolean> {
  const deleted = await db
    .delete(wordbookEntries)
    .where(and(eq(wordbookEntries.id, id), eq(wordbookEntries.userId, userId)))
    .returning({ id: wordbookEntries.id });
  return deleted.length > 0;
}

/** Increments lookup_count and bumps updated_at on an existing word without calling AI. */
export async function bumpWordbookLookup(
  db: Db,
  userId: string,
  id: string,
): Promise<WordbookEntry | null> {
  const [updated] = await db
    .update(wordbookEntries)
    .set({
      lookupCount: sql`${wordbookEntries.lookupCount} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(wordbookEntries.id, id), eq(wordbookEntries.userId, userId)))
    .returning();
  return updated ?? null;
}

export function serializeWordEntry(row: WordbookEntry) {
  return {
    id: row.id,
    term: row.term,
    ipaUs: row.ipaUs,
    ipaUk: row.ipaUk,
    respelling: row.respelling,
    register: row.register,
    meaning: row.meaning,
    secondLangGloss: row.secondLangGloss,
    secondLangNote: row.secondLangNote,
    secondLang: row.secondLang,
    examples: row.examples ?? [],
    contextSentence: row.contextSentence,
    articleId: row.articleId,
    sourceTitle: row.sourceTitle,
    sourceUrl: row.sourceUrl,
    contrast: row.contrast,
    collocations: row.collocations ?? [],
    tags: row.tags ?? [],
    status: row.status,
    lookupCount: row.lookupCount,
    note: row.note,
    savedAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type SerializedWordEntry = ReturnType<typeof serializeWordEntry>;
