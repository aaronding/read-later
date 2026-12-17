import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getWordbookSettings, listWordbookEntries, serializeWordEntry } from "@/lib/wordbook";
import {
  buildWordsExportPayload,
  exportWordsToCsv,
  exportWordsToMarkdown,
} from "@/lib/wordbook-export";

export const maxDuration = 60;

/** GET /api/words/export?format=csv|markdown|json, for the signed-in user. */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const formatParam = new URL(request.url).searchParams.get("format");
  const format =
    formatParam === "csv" ? "csv" : formatParam === "markdown" ? "markdown" : "json";

  const db = getDb();
  const [rows, settings] = await Promise.all([
    listWordbookEntries(db, user.id),
    getWordbookSettings(db, user.id),
  ]);
  const payload = buildWordsExportPayload(rows.map(serializeWordEntry), settings);
  const date = payload.exportedAt.slice(0, 10);

  const [body, contentType, ext] =
    format === "csv"
      ? [exportWordsToCsv(payload.words), "text/csv; charset=utf-8", "csv"]
      : format === "markdown"
        ? [exportWordsToMarkdown(payload), "text/markdown; charset=utf-8", "md"]
        : [JSON.stringify(payload, null, 2), "application/json; charset=utf-8", "json"];

  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="readsooner-words-${date}.${ext}"`,
      "Cache-Control": "no-store",
    },
  });
}
