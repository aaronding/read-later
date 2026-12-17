import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import {
  bumpWordbookLookup,
  findWordbookEntryByTerm,
  getWordbookSettings,
  saveWordbookEntry,
  serializeWordEntry,
} from "@/lib/wordbook";
import { lookupWordOrQuestion } from "@/lib/wordbook-ai";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: {
    query?: string;
    contextSentence?: string;
    articleId?: string;
    articleTitle?: string;
    forceWord?: boolean;
    autoSave?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) return NextResponse.json({ error: "Query is required" }, { status: 400 });

  const db = getDb();
  const contextSentence = typeof body.contextSentence === "string" ? body.contextSentence.trim() : "";

  // Fast $0 cache hit: if the exact normalized term is already saved and no new context was given,
  // bump its lookup count and return the existing card without calling AI.
  if (!contextSentence) {
    const existing = await findWordbookEntryByTerm(db, user.id, query);
    if (existing) {
      const bumped = (await bumpWordbookLookup(db, user.id, existing.id)) ?? existing;
      const serialized = serializeWordEntry(bumped);
      return NextResponse.json({
        result: {
          kind: "word" as const,
          term: serialized.term,
          ipaUs: serialized.ipaUs,
          ipaUk: serialized.ipaUk,
          respelling: serialized.respelling,
          register: serialized.register,
          meaning: serialized.meaning,
          secondLangGloss: serialized.secondLangGloss,
          secondLangNote: serialized.secondLangNote,
          secondLang: serialized.secondLang,
          examples: serialized.examples,
          contrast: serialized.contrast,
          collocations: serialized.collocations,
          tags: serialized.tags,
          existingId: serialized.id,
          existingLookupCount: serialized.lookupCount,
        },
        autoSaved: true,
        savedEntry: serialized,
        existed: true,
        fromCache: true,
      });
    }
  }

  const prefs = await getWordbookSettings(db, user.id);

  try {
    const result = await lookupWordOrQuestion(db, {
      userId: user.id,
      query,
      contextSentence: typeof body.contextSentence === "string" ? body.contextSentence : null,
      articleTitle: typeof body.articleTitle === "string" ? body.articleTitle : null,
      articleId: typeof body.articleId === "string" ? body.articleId : null,
      prefs,
      forceWord: Boolean(body.forceWord),
    });

    // Auto-save when requested (e.g., Wordbook lookup) or when defining in Reader with autoSaveOnDefine enabled.
    const shouldSave =
      result.kind === "word" && (Boolean(body.autoSave) || (Boolean(body.forceWord) && prefs.autoSaveOnDefine));

    if (shouldSave) {
      const { entry, existed } = await saveWordbookEntry(db, user.id, {
        term: result.term,
        ipaUs: result.ipaUs,
        ipaUk: result.ipaUk,
        respelling: result.respelling,
        register: result.register,
        meaning: result.meaning,
        secondLangGloss: result.secondLangGloss,
        secondLangNote: result.secondLangNote,
        secondLang: result.secondLang,
        examples: result.examples,
        contextSentence: typeof body.contextSentence === "string" ? body.contextSentence : null,
        articleId: typeof body.articleId === "string" ? body.articleId : null,
        sourceTitle: typeof body.articleTitle === "string" ? body.articleTitle : null,
        contrast: result.contrast,
        collocations: result.collocations,
        tags: result.tags,
      });
      return NextResponse.json({
        result,
        autoSaved: true,
        savedEntry: serializeWordEntry(entry),
        existed,
      });
    }

    return NextResponse.json({ result, autoSaved: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lookup failed";
    const status = message.includes("allowance") ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
