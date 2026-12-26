import { and, asc, eq } from "drizzle-orm";
import { envInt, isEmailAdmin } from "@/config/env";
import type { Db } from "@/db";
import { articleQuestions, articles, type Article, type ArticleQuestion } from "@/db/schema";
import { getAllowance } from "@/lib/allowance";
import { errorMessage } from "@/lib/error-message";
import { getCatalogModelRuntime } from "@/lib/model-catalog";
import { getSettings } from "@/lib/settings";
import { prepareArticleText } from "@/lib/summarize/prompt";
import { MAX_QA_QUESTION_CHARS, QA_SYSTEM_PROMPT, buildQaMessages } from "@/lib/summarize/qa-prompt";
import { QA_FAILURES, SummaryError, maxInputChars } from "@/lib/summarize/shared";
import { streamModelText } from "@/lib/summarize/summarize";
import { recordUsage } from "@/lib/usage";

export const DEFAULT_MAX_QA_PER_ARTICLE = 10;

/** Maximum saved Q&As per article for this user, or null for admins (unlimited). */
export function qaLimitForUser(email: string): number | null {
  if (isEmailAdmin(email)) return null;
  return Math.max(1, envInt("QA_MAX_PER_ARTICLE", DEFAULT_MAX_QA_PER_ARTICLE));
}

export async function listArticleQuestions(db: Db, userId: string, articleId: string): Promise<ArticleQuestion[]> {
  return db
    .select()
    .from(articleQuestions)
    .where(and(eq(articleQuestions.userId, userId), eq(articleQuestions.articleId, articleId)))
    .orderBy(asc(articleQuestions.createdAt), asc(articleQuestions.id));
}

export async function deleteArticleQuestion(
  db: Db,
  userId: string,
  articleId: string,
  questionId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(articleQuestions)
    .where(
      and(
        eq(articleQuestions.id, questionId),
        eq(articleQuestions.articleId, articleId),
        eq(articleQuestions.userId, userId),
      ),
    )
    .returning({ id: articleQuestions.id });
  return deleted.length > 0;
}

export interface QaPreflightResult {
  article: Article;
  history: ArticleQuestion[];
  model: string;
}

export type QaPreflightError =
  | { status: 400; code: "invalid_question" | "no_text"; error: ReturnType<typeof errorMessage> }
  | { status: 403; code: "monthly_limit"; error: ReturnType<typeof errorMessage> }
  | { status: 404; code: "not_found"; error: ReturnType<typeof errorMessage> }
  | { status: 429; code: "limit_reached"; error: ReturnType<typeof errorMessage> };

/** Validates the article, question, monthly allowance and per-article cap before opening a stream. */
export async function preflightArticleQuestion(
  db: Db,
  { userId, email, articleId, rawQuestion }: { userId: string; email: string; articleId: string; rawQuestion: string },
): Promise<{ ok: true; data: QaPreflightResult; question: string } | { ok: false; failure: QaPreflightError }> {
  const question = rawQuestion.trim();
  if (!question || question.length > MAX_QA_QUESTION_CHARS) {
    return {
      ok: false,
      failure: {
        status: 400,
        code: "invalid_question",
        error: errorMessage("qa.invalidQuestion", { max: MAX_QA_QUESTION_CHARS }),
      },
    };
  }

  const [article] = await db
    .select()
    .from(articles)
    .where(and(eq(articles.id, articleId), eq(articles.userId, userId)))
    .limit(1);
  if (!article) {
    return {
      ok: false,
      failure: { status: 404, code: "not_found", error: errorMessage("qa.notFound") },
    };
  }
  if (!article.textContent?.trim()) {
    return {
      ok: false,
      failure: { status: 400, code: "no_text", error: errorMessage("qa.noText") },
    };
  }

  const [allowance, history, settings] = await Promise.all([
    getAllowance(db, userId),
    listArticleQuestions(db, userId, articleId),
    getSettings(db, userId),
  ]);
  if (allowance.reached) {
    return {
      ok: false,
      failure: { status: 403, code: "monthly_limit", error: errorMessage("qa.monthlyLimit") },
    };
  }

  const limit = qaLimitForUser(email);
  if (limit !== null && history.length >= limit) {
    return {
      ok: false,
      failure: { status: 429, code: "limit_reached", error: errorMessage("qa.limitReached", { max: limit }) },
    };
  }

  return {
    ok: true,
    question,
    data: { article, history, model: settings.qaModel },
  };
}

/**
 * Streams an answer grounded in the article, records AI usage under kind "qa",
 * and persists the completed Q&A row in `article_questions`.
 */
export async function answerArticleQuestion(
  db: Db,
  {
    userId,
    article,
    history,
    model,
    question,
    signal,
    onDelta,
  }: {
    userId: string;
    article: Article;
    history: ArticleQuestion[];
    model: string;
    question: string;
    signal?: AbortSignal;
    onDelta: (chunk: string) => void;
  },
): Promise<ArticleQuestion> {
  const prepared = prepareArticleText(article.textContent ?? "", maxInputChars());
  const messages = buildQaMessages(
    {
      title: article.title,
      siteName: article.siteName,
      url: article.url,
      author: article.author,
      publishedAt: article.publishedAt,
      text: article.textContent ?? "",
      previewOnly: article.previewOnly,
    },
    prepared,
    history.map((turn) => ({ question: turn.question, answer: turn.answer })),
    question,
  );

  const runtime = await getCatalogModelRuntime(db, model);
  const result = await streamModelText({
    model,
    provider: runtime?.provider,
    serverFallback: runtime?.serverFallback,
    price: runtime?.price,
    system: QA_SYSTEM_PROMPT,
    messages,
    effort: "low",
    signal,
    failures: QA_FAILURES,
    onDelta,
    onAnswer: async (usage) => {
      await recordUsage(
        db,
        { userId, articleId: article.id, summaryId: null, kind: "qa", model },
        usage,
      );
    },
  });

  const [saved] = await db
    .insert(articleQuestions)
    .values({
      userId,
      articleId: article.id,
      question,
      answer: result.text,
      model,
      servedModel: result.servedModel,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
    })
    .returning();

  if (!saved) {
    throw new SummaryError(errorMessage("qa.empty"), true);
  }
  return saved;
}
