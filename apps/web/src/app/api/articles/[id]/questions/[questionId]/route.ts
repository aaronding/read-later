import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { deleteArticleQuestion } from "@/lib/qa";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DELETE /api/articles/[id]/questions/[questionId] — deletes one saved Q&A turn for the signed-in user. */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; questionId: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false }, { status: 401 });

  const { id, questionId } = await params;
  if (!UUID_RE.test(id) || !UUID_RE.test(questionId)) {
    return Response.json({ ok: false }, { status: 404 });
  }

  const deleted = await deleteArticleQuestion(getDb(), user.id, id, questionId);
  if (!deleted) return Response.json({ ok: false }, { status: 404 });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
