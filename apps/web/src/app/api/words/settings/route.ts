import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getWordbookSettings, saveWordbookSettings } from "@/lib/wordbook";
import type { WordbookPrefs } from "@/lib/wordbook-prefs";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const settings = await getWordbookSettings(getDb(), user.id);
  return NextResponse.json({ settings });
}

export async function PATCH(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: Partial<WordbookPrefs>;
  try {
    body = (await request.json()) as Partial<WordbookPrefs>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const settings = await saveWordbookSettings(getDb(), user.id, body);
  return NextResponse.json({ settings });
}
