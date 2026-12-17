import { NextResponse } from "next/server";
import { getDb } from "@/db";
import type { WordStatus } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { deleteWordbookEntry, serializeWordEntry, updateWordbookEntry } from "@/lib/wordbook";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  let body: { status?: WordStatus; note?: string; tags?: string[]; reviewed?: boolean };
  try {
    body = (await request.json()) as { status?: WordStatus; note?: string; tags?: string[]; reviewed?: boolean };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const updated = await updateWordbookEntry(getDb(), user.id, id, {
    status: body.status,
    note: body.note,
    tags: body.tags,
    reviewed: body.reviewed,
  });
  if (!updated) return NextResponse.json({ error: "Word not found" }, { status: 404 });
  return NextResponse.json({ entry: serializeWordEntry(updated) });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const deleted = await deleteWordbookEntry(getDb(), user.id, id);
  if (!deleted) return NextResponse.json({ error: "Word not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
