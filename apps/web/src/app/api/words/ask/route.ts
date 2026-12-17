import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getWordbookEntry, getWordbookSettings } from "@/lib/wordbook";
import { askReaderSelection, askWordFollowUp } from "@/lib/wordbook-ai";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: {
    wordId?: string;
    articleId?: string;
    articleTitle?: string;
    selection?: string;
    contextSentence?: string;
    question?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return NextResponse.json({ error: "Question is required" }, { status: 400 });

  const db = getDb();
  const prefs = await getWordbookSettings(db, user.id);

  try {
    if (typeof body.wordId === "string" && body.wordId) {
      const word = await getWordbookEntry(db, user.id, body.wordId);
      if (!word) return NextResponse.json({ error: "Word not found" }, { status: 404 });
      const answer = await askWordFollowUp(db, { userId: user.id, word, question, prefs });
      return NextResponse.json({ answer });
    }

    if (typeof body.selection === "string" && body.selection.trim()) {
      const answer = await askReaderSelection(db, {
        userId: user.id,
        articleId: typeof body.articleId === "string" && body.articleId ? body.articleId : null,
        articleTitle: typeof body.articleTitle === "string" && body.articleTitle ? body.articleTitle : null,
        selection: body.selection,
        contextSentence: typeof body.contextSentence === "string" ? body.contextSentence : null,
        question,
        prefs,
      });
      return NextResponse.json({ answer });
    }

    return NextResponse.json({ error: "Provide either wordId or selection" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to answer question";
    const status = message.includes("allowance") ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
