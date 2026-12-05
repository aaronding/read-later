import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { parseOfflineRequest } from "@/lib/offline/copy";
import { applyOfflineActions, loadOfflineCopies } from "@/lib/offline/server";

/**
 * POST /api/offline with `{ have, actions?, autoKeepLimit? }`, for the
 * signed-in user: replays any offline actions first, then returns new or
 * changed copies (including auto-kept unread Inbox articles when requested)
 * and removed ids (decisions 153, 162).
 */
export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false }, { status: 401 });
  const parsed = parseOfflineRequest(await request.json().catch(() => null));
  if (!parsed) return Response.json({ ok: false }, { status: 400 });
  const db = getDb();
  const appliedActions = await applyOfflineActions(db, user.id, parsed.actions);
  const sync = await loadOfflineCopies(db, user.id, parsed.have, { autoKeepLimit: parsed.autoKeepLimit });
  return Response.json({ ...sync, appliedActions }, { headers: { "Cache-Control": "no-store" } });
}
