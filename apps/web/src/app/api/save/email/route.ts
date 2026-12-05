import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { isEmailAdmin, isEmailAllowed } from "@/config/env";
import { getDb } from "@/db";
import { articles } from "@/db/schema";
import { cleanEmailAddress, extractEmailArticle } from "@/lib/extract/email";
import { findInboxOwner } from "@/lib/inbox-address";
import { MIN_SUMMARY_WORDS, requestSummary } from "@/lib/jobs/handlers";
import { scheduleJobProcessing } from "@/lib/jobs/schedule";
import { maxHtmlBytes, rememberUrls } from "@/lib/save";
import { refreshSearchVector } from "@/lib/search-index";
import { getSettings, modelsForNewSave } from "@/lib/settings";

export const maxDuration = 300;

function validIngestSecret(request: Request): boolean {
  const secret = process.env.EMAIL_INGEST_SECRET;
  if (!secret) return false;
  const auth = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  if (!match) return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(match[1]!);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const EmailPayload = z.object({
  to: z.string().trim().min(1).max(320),
  from: z.string().trim().min(1).max(320),
  fromName: z.string().trim().max(200).nullish(),
  subject: z.string().trim().max(500).nullish(),
  html: z.string().nullish(),
  text: z.string().nullish(),
  date: z.string().max(100).nullish(),
  messageId: z.string().trim().max(500).nullish(),
});

function emailDedupeKey(input: { messageId?: string | null; from: string; subject?: string | null; date?: string | null }): string {
  const basis = input.messageId?.trim() || `${input.from}|${input.subject ?? ""}|${input.date ?? ""}`;
  const digest = createHash("sha256").update(basis, "utf8").digest("hex").slice(0, 32);
  return `email:${digest}`;
}

/**
 * POST /api/save/email — ingests a parsed newsletter email from the Cloudflare
 * Email Worker (authenticated by EMAIL_INGEST_SECRET) into the recipient
 * user's Inbox and queues summarization (decision 164).
 */
export async function POST(request: Request): Promise<Response> {
  if (!validIngestSecret(request)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > maxHtmlBytes()) {
    return Response.json({ ok: false, error: "Email too large" }, { status: 413 });
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = EmailPayload.safeParse(json);
  if (!parsed.success) {
    return Response.json({ ok: false, error: "Invalid email payload" }, { status: 400 });
  }

  const db = getDb();
  const owner = await findInboxOwner(db, parsed.data.to);
  if (!owner) {
    return Response.json({ ok: false, error: "Unknown inbox address" }, { status: 404 });
  }
  if (!isEmailAllowed(owner.email)) {
    return Response.json({ ok: false, error: "Account not allowed" }, { status: 403 });
  }

  const normalizedUrl = emailDedupeKey(parsed.data);
  const [existing] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.userId, owner.userId), eq(articles.normalizedUrl, normalizedUrl)))
    .limit(1);
  if (existing) {
    return Response.json({ ok: true, id: existing.id, outcome: "duplicate" }, { status: 200 });
  }

  const extracted = extractEmailArticle(parsed.data);
  const senderAddr = cleanEmailAddress(parsed.data.from);
  const url = extracted.webUrl ?? (senderAddr ? `mailto:${senderAddr}` : normalizedUrl);
  const settings = await getSettings(db, owner.userId);
  const admin = isEmailAdmin(owner.email);
  const wantSummaries = extracted.wordCount >= MIN_SUMMARY_WORDS;

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(articles)
      .values({
        userId: owner.userId,
        url,
        normalizedUrl,
        status: "ready",
        saveSource: "email",
        contentSource: "server",
        title: extracted.title,
        author: extracted.author,
        siteName: extracted.siteName,
        publishedAt: extracted.publishedAt,
        lang: extracted.lang,
        excerpt: extracted.excerpt,
        contentHtml: extracted.contentHtml,
        textContent: extracted.textContent,
        wordCount: extracted.wordCount,
        readingMinutes: extracted.readingMinutes,
        previewOnly: false,
        summaryModel: settings.defaultModel,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) return null;
    await rememberUrls(tx, row, [normalizedUrl]);
    await refreshSearchVector(tx, row.id);
    if (wantSummaries) {
      for (const model of modelsForNewSave(settings, admin)) {
        await requestSummary(tx, { userId: owner.userId, articleId: row.id, model });
      }
    }
    return row;
  });

  if (!created) {
    return Response.json({ ok: true, outcome: "duplicate" }, { status: 200 });
  }
  if (wantSummaries) scheduleJobProcessing();
  return Response.json({ ok: true, id: created.id, outcome: "created", queued: wantSummaries }, { status: 201 });
}
