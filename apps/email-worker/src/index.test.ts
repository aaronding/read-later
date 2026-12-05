import { describe, expect, it, vi } from "vitest";
import { ingestEmail, type EmailMessageLike } from "./index";

function streamOf(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

describe("ingestEmail", () => {
  const env = { APP_URL: "https://www.readsooner.com/", EMAIL_INGEST_SECRET: "secret-123" };

  it("parses a MIME newsletter and posts it to /api/save/email", async () => {
    const raw = [
      "From: Stratechery <ben@stratechery.example>",
      "To: abcdef1234567890@in.readsooner.com",
      "Subject: Weekly Notes",
      "Message-ID: <msg-42@stratechery.example>",
      "Date: Fri, 04 Dec 2026 12:00:00 +0000",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<html><body><h1>Weekly Notes</h1><p>Hello world.</p></body></html>",
    ].join("\r\n");

    const setReject = vi.fn();
    const message: EmailMessageLike = {
      from: "ben@stratechery.example",
      to: "abcdef1234567890@in.readsooner.com",
      raw: streamOf(raw),
      setReject,
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, id: "art-1" }), { status: 201 }));
    const res = await ingestEmail(message, env, fetchMock as unknown as typeof fetch);

    expect(res.status).toBe(201);
    expect(setReject).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://www.readsooner.com/api/save/email");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-123");
    expect(JSON.parse(String(init.body))).toMatchObject({
      to: "abcdef1234567890@in.readsooner.com",
      from: "ben@stratechery.example",
      fromName: "Stratechery",
      subject: "Weekly Notes",
      messageId: "<msg-42@stratechery.example>",
    });
  });

  it("rejects unknown recipients and oversized messages", async () => {
    const setReject = vi.fn();
    const message: EmailMessageLike = {
      from: "sender@example.com",
      to: "unknown@in.readsooner.com",
      raw: streamOf("From: sender@example.com\r\nSubject: Hi\r\n\r\nHello"),
      setReject,
    };
    const fetchMock = vi.fn(async () => new Response("Not found", { status: 404 }));
    await ingestEmail(message, env, fetchMock as unknown as typeof fetch);
    expect(setReject).toHaveBeenCalledOnce();

    const bigReject = vi.fn();
    const big: EmailMessageLike = {
      from: "sender@example.com",
      to: "abcdef1234567890@in.readsooner.com",
      raw: streamOf(""),
      rawSize: 5 * 1024 * 1024,
      setReject: bigReject,
    };
    const res = await ingestEmail(big, env, fetchMock as unknown as typeof fetch);
    expect(res.status).toBe(413);
    expect(bigReject).toHaveBeenCalledOnce();
  });
});
