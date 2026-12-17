import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import {
  getWordbookSettings,
  listWordbookEntries,
  saveWordbookEntry,
  serializeWordEntry,
  type SaveWordInput,
} from "@/lib/wordbook";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getDb();
  const [rows, settings] = await Promise.all([
    listWordbookEntries(db, user.id),
    getWordbookSettings(db, user.id),
  ]);
  return NextResponse.json({
    words: rows.map(serializeWordEntry),
    settings,
  });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: Partial<SaveWordInput>;
  try {
    body = (await request.json()) as Partial<SaveWordInput>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (typeof body.term !== "string" || !body.term.trim() || typeof body.meaning !== "string" || !body.meaning.trim()) {
    return NextResponse.json({ error: "Term and meaning are required" }, { status: 400 });
  }

  try {
    const { entry, existed } = await saveWordbookEntry(getDb(), user.id, {
      term: body.term,
      ipaUs: body.ipaUs ?? null,
      ipaUk: body.ipaUk ?? null,
      respelling: body.respelling ?? null,
      register: body.register ?? null,
      meaning: body.meaning,
      secondLangGloss: body.secondLangGloss ?? null,
      secondLangNote: body.secondLangNote ?? null,
      secondLang: body.secondLang ?? null,
      examples: Array.isArray(body.examples) ? body.examples.filter((x): x is string => typeof x === "string") : [],
      contextSentence: body.contextSentence ?? null,
      articleId: typeof body.articleId === "string" ? body.articleId : null,
      sourceTitle: body.sourceTitle ?? null,
      sourceUrl: body.sourceUrl ?? null,
      contrast: body.contrast ?? null,
      collocations: Array.isArray(body.collocations)
        ? body.collocations.filter((x): x is string => typeof x === "string")
        : [],
      tags: Array.isArray(body.tags) ? body.tags.filter((x): x is string => typeof x === "string") : [],
      note: typeof body.note === "string" ? body.note : "",
    });
    return NextResponse.json({ entry: serializeWordEntry(entry), existed }, { status: existed ? 200 : 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to save word";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
