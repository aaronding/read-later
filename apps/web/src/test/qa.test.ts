import type Anthropic from "@anthropic-ai/sdk";
import type { GoogleGenAI } from "@google/genai";
import { createTranslator } from "next-intl";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { articles } from "@/db/schema";
import { loadMessages } from "@/i18n/messages";
import { exportToMarkdown, loadExport } from "@/lib/export";
import {
  answerArticleQuestion,
  deleteArticleQuestion,
  listArticleQuestions,
  preflightArticleQuestion,
} from "@/lib/qa";
import { setAnthropicClient, setGeminiClient } from "@/lib/summarize/summarize";
import { modelUsageReport, usageReport } from "@/lib/usage";
import { createTestDb, createTestUser } from "./db";

let db: Db;
let close: () => Promise<void>;
let articleId: string;

const originalAdmin = process.env.ADMIN_EMAILS;
const originalLimit = process.env.QA_MAX_PER_ARTICLE;
const originalMonthly = process.env.AI_MONTHLY_LIMIT_USD;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  await createTestUser(db, "reader@example.com", "user-1");
  await createTestUser(db, "admin@example.com", "user-admin");
  const [article] = await db
    .insert(articles)
    .values({
      userId: "user-1",
      url: "https://example.com/orchards",
      normalizedUrl: "https://example.com/orchards",
      status: "ready",
      title: "Public Orchards",
      siteName: "City Journal",
      textContent: "Sixty towns planted 400 apple trees maintained by local volunteers.",
      contentHtml: "<p>Sixty towns planted 400 apple trees maintained by local volunteers.</p>",
    })
    .returning();
  articleId = article!.id;
});

afterEach(() => {
  setGeminiClient(undefined);
  setAnthropicClient(undefined);
  if (originalAdmin === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = originalAdmin;
  if (originalLimit === undefined) delete process.env.QA_MAX_PER_ARTICLE;
  else process.env.QA_MAX_PER_ARTICLE = originalLimit;
  if (originalMonthly === undefined) delete process.env.AI_MONTHLY_LIMIT_USD;
  else process.env.AI_MONTHLY_LIMIT_USD = originalMonthly;
});

afterAll(async () => {
  await close();
});

function fakeGemini(chunks: string[]): GoogleGenAI {
  return {
    models: {
      generateContentStream: async () => ({
        async *[Symbol.asyncIterator]() {
          for (let i = 0; i < chunks.length; i++) {
            const isLast = i === chunks.length - 1;
            yield {
              text: chunks[i],
              modelVersion: "models/gemini-4-hydrogen",
              candidates: isLast ? [{ finishReason: "STOP" }] : [{}],
              usageMetadata: isLast
                ? { promptTokenCount: 250, candidatesTokenCount: 40, thoughtsTokenCount: 10 }
                : undefined,
            };
          }
        },
      }),
    },
  } as unknown as GoogleGenAI;
}

function fakeClaude(chunks: string[]): Anthropic {
  return {
    beta: {
      messages: {
        stream: () => {
          const listeners: Array<(delta: string) => void> = [];
          return {
            on(event: string, cb: (delta: string) => void) {
              if (event === "text") listeners.push(cb);
            },
            async finalMessage() {
              for (const chunk of chunks) {
                for (const cb of listeners) cb(chunk);
              }
              return {
                model: "claude-haiku-5-5",
                stop_reason: "end_turn",
                content: [{ type: "text", text: chunks.join("") }],
                usage: { input_tokens: 300, output_tokens: 50 },
              };
            },
          };
        },
      },
    },
  } as unknown as Anthropic;
}

describe("Ask this article Q&A", () => {
  it("streams via Gemini and Claude, persists turns, records qa usage, exports, enforces limits, and deletes", async () => {
    process.env.QA_MAX_PER_ARTICLE = "2";
    process.env.ADMIN_EMAILS = "admin@example.com";
    process.env.AI_MONTHLY_LIMIT_USD = "none";

    // Turn 1 via Gemini 4 Hydrogen
    setGeminiClient(fakeGemini(["Sixty towns ", "planted 400 apple trees."]));
    const check1 = await preflightArticleQuestion(db, {
      userId: "user-1",
      email: "reader@example.com",
      articleId,
      rawQuestion: "How many trees were planted?",
    });
    expect(check1.ok).toBe(true);
    if (!check1.ok) return;

    const deltas1: string[] = [];
    const saved1 = await answerArticleQuestion(db, {
      userId: "user-1",
      article: check1.data.article,
      history: check1.data.history,
      model: "gemini-4-hydrogen",
      question: check1.question,
      onDelta: (d) => deltas1.push(d),
    });
    expect(deltas1).toEqual(["Sixty towns ", "planted 400 apple trees."]);
    expect(saved1.answer).toBe("Sixty towns planted 400 apple trees.");
    expect(saved1.inputTokens).toBe(250);
    expect(saved1.outputTokens).toBe(50);

    // Turn 2 via Claude Haiku 5.5
    setAnthropicClient(fakeClaude(["Local volunteers ", "maintain them."]));
    const check2 = await preflightArticleQuestion(db, {
      userId: "user-1",
      email: "reader@example.com",
      articleId,
      rawQuestion: "Who maintains them?",
    });
    expect(check2.ok).toBe(true);
    if (!check2.ok) return;

    const deltas2: string[] = [];
    const saved2 = await answerArticleQuestion(db, {
      userId: "user-1",
      article: check2.data.article,
      history: check2.data.history,
      model: "claude-haiku-5-5",
      question: check2.question,
      onDelta: (d) => deltas2.push(d),
    });
    expect(deltas2).toEqual(["Local volunteers ", "maintain them."]);
    expect(saved2.answer).toBe("Local volunteers maintain them.");

    // Non-admin hits per-article limit (2) on the 3rd question.
    const check3 = await preflightArticleQuestion(db, {
      userId: "user-1",
      email: "reader@example.com",
      articleId,
      rawQuestion: "One more question?",
    });
    expect(check3).toMatchObject({ ok: false, failure: { status: 429, code: "limit_reached" } });

    // Usage reports count both Q&A answers under questions.
    const [userUsage] = await usageReport(db, "month");
    expect(userUsage).toMatchObject({ userId: "user-1", summaries: 0, translations: 0, questions: 2 });
    const models = await modelUsageReport(db, "month");
    expect(models.reduce((sum, row) => sum + row.questions, 0)).toBe(2);

    // Export includes saved Q&A turns in both JSON and Markdown.
    const exported = await loadExport(db, "user-1");
    expect(exported.articles[0]!.questions).toHaveLength(2);
    const messages = await loadMessages("en");
    const md = exportToMarkdown(
      exported,
      createTranslator({ locale: "en", messages, namespace: "Export" }),
      createTranslator({ locale: "en", messages, namespace: "Errors" }),
    );
    expect(md).toContain("### Questions & Answers");
    expect(md).toContain("**How many trees were planted?**");
    expect(md).toContain("Sixty towns planted 400 apple trees.");

    // Another user cannot delete user-1's question, while user-1 can.
    expect(await deleteArticleQuestion(db, "user-admin", articleId, saved1.id)).toBe(false);
    expect(await deleteArticleQuestion(db, "user-1", articleId, saved1.id)).toBe(true);
    const remaining = await listArticleQuestions(db, "user-1", articleId);
    expect(remaining.map((q) => q.id)).toEqual([saved2.id]);
  });

  it("blocks Q&A when the user's monthly AI allowance is reached", async () => {
    process.env.AI_MONTHLY_LIMIT_USD = "0";
    process.env.QA_MAX_PER_ARTICLE = "10";
    const check = await preflightArticleQuestion(db, {
      userId: "user-1",
      email: "reader@example.com",
      articleId,
      rawQuestion: "Any other details?",
    });
    expect(check).toMatchObject({ ok: false, failure: { status: 403, code: "monthly_limit" } });
  });
});
