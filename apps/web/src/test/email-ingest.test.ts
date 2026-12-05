// Integration test for newsletter inbox addresses and POST /api/save/email.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/save/email/route";
import type { Db } from "@/db";
import { articles, inboxAddresses, jobs } from "@/db/schema";
import { createOrRotateInboxAddress, disableInboxAddress, extractInboxLocalPart, getActiveInboxAddress } from "@/lib/inbox-address";
import { createTestDb, createTestUser } from "./db";

vi.mock("@vercel/functions", () => ({ waitUntil: () => {}, attachDatabasePool: () => {} }));

let db: Db;
let close: () => Promise<void>;
const savedEnv = { ...process.env };

beforeAll(async () => {
  process.env.ALLOWED_EMAILS = "owner@example.com";
  process.env.RUN_JOBS_AFTER_RESPONSE = "false";
  process.env.EMAIL_INBOX_DOMAIN = "in.readsooner.com";
  process.env.EMAIL_INGEST_SECRET = "test-email-secret";
  ({ db, close } = await createTestDb());
  await createTestUser(db);
});

afterAll(async () => {
  await close();
  process.env = savedEnv;
});

beforeEach(async () => {
  await db.delete(jobs);
  await db.delete(articles);
  await db.delete(inboxAddresses);
});

function emailRequest(body: unknown, secret = "test-email-secret") {
  return new Request("http://localhost/api/save/email", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("newsletter inbox addresses and /api/save/email", () => {
  it("parses recipient local parts with display names and +tags", () => {
    expect(extractInboxLocalPart("Reader <abcdef123456+substack@in.readsooner.com>")).toBe("abcdef123456");
    expect(extractInboxLocalPart("ABCDEF123456@in.readsooner.com")).toBe("abcdef123456");
    expect(extractInboxLocalPart("short@in.readsooner.com")).toBeNull();
  });

  it("creates, rotates and disables per-user inbox addresses", async () => {
    const first = await createOrRotateInboxAddress(db, "user-1");
    expect((await getActiveInboxAddress(db, "user-1"))?.localPart).toBe(first.localPart);

    const second = await createOrRotateInboxAddress(db, "user-1");
    expect(second.localPart).not.toBe(first.localPart);
    expect((await getActiveInboxAddress(db, "user-1"))?.localPart).toBe(second.localPart);

    await disableInboxAddress(db, "user-1");
    expect(await getActiveInboxAddress(db, "user-1")).toBeNull();
  });

  it("ingests a newsletter, queues summarization and deduplicates by Message-ID", async () => {
    const addr = await createOrRotateInboxAddress(db, "user-1");
    const longBody = "<p>" + "Detailed newsletter analysis about urban forestry and community orchards. ".repeat(15) + "</p>";
    const payload = {
      to: `${addr.localPart}@in.readsooner.com`,
      from: "editor@weekly.example",
      fromName: "Weekly Dispatch",
      subject: "Orchard Economics",
      html: `<html><body><h1>Orchard Economics</h1>${longBody}</body></html>`,
      messageId: "<issue-99@weekly.example>",
    };

    const res = await POST(emailRequest(payload));
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data).toMatchObject({ ok: true, outcome: "created", queued: true });

    const [article] = await db.select().from(articles).where(eq(articles.id, data.id));
    expect(article).toMatchObject({
      userId: "user-1",
      saveSource: "email",
      status: "ready",
      title: "Orchard Economics",
      siteName: "Weekly Dispatch",
    });
    const queued = await db.select().from(jobs).where(eq(jobs.articleId, data.id));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.type).toBe("summarize");

    // Duplicate delivery with same Message-ID doesn't create a second article.
    const dup = await POST(emailRequest(payload));
    expect(dup.status).toBe(200);
    expect(await dup.json()).toMatchObject({ ok: true, id: data.id, outcome: "duplicate" });
    expect(await db.select().from(articles)).toHaveLength(1);
  });

  it("rejects unauthorized callers, unknown/revoked addresses and blocked accounts", async () => {
    const addr = await createOrRotateInboxAddress(db, "user-1");
    const body = { to: `${addr.localPart}@in.readsooner.com`, from: "a@b.example", subject: "Hi", text: "Hello" };

    expect((await POST(emailRequest(body, "wrong-secret"))).status).toBe(401);
    expect((await POST(emailRequest({ ...body, to: "nonexistent12345@in.readsooner.com" }))).status).toBe(404);

    process.env.BLOCKED_EMAILS = "owner@example.com";
    try {
      expect((await POST(emailRequest(body))).status).toBe(403);
    } finally {
      delete process.env.BLOCKED_EMAILS;
    }

    await disableInboxAddress(db, "user-1");
    expect((await POST(emailRequest(body))).status).toBe(404);
  });
});
