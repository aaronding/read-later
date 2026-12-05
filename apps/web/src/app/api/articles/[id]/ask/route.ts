import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { getDb } from "@/db";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { errorMessage, translateError } from "@/lib/error-message";
import { answerArticleQuestion, preflightArticleQuestion } from "@/lib/qa";
import { SummaryError } from "@/lib/summarize/shared";

// Interactive streaming Q&A; 60 seconds is ample for a fast model answer.
export const maxDuration = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AskBody = z.object({ question: z.string() });

function sseEvent(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * POST /api/articles/[id]/ask
 * Streams a live answer grounded in the article via Server-Sent Events, records
 * AI usage under kind "qa", and persists the Q&A turn in `article_questions`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, code: "unauthorized" }, { status: 401 });

  const { id } = await params;
  const tErrors = await getTranslations("Errors");
  if (!UUID_RE.test(id)) {
    return Response.json(
      { ok: false, code: "not_found", error: translateError(tErrors, errorMessage("qa.notFound")) },
      { status: 404 },
    );
  }

  let parsedBody: z.infer<typeof AskBody>;
  try {
    parsedBody = AskBody.parse(await request.json());
  } catch {
    return Response.json(
      { ok: false, code: "bad_request", error: translateError(tErrors, errorMessage("qa.invalidQuestion", { max: 1000 })) },
      { status: 400 },
    );
  }

  const db = getDb();
  const check = await preflightArticleQuestion(db, {
    userId: user.id,
    email: user.email,
    articleId: id,
    rawQuestion: parsedBody.question,
  });
  if (!check.ok) {
    return Response.json(
      { ok: false, code: check.failure.code, error: translateError(tErrors, check.failure.error) },
      { status: check.failure.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  const admin = isAdmin(user);
  const { article, history, model } = check.data;
  const question = check.question;
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  request.signal.addEventListener("abort", onAbort, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueue = (event: string, payload: unknown) => {
        if (abortController.signal.aborted) return;
        try {
          controller.enqueue(sseEvent(event, payload));
        } catch {
          // Stream already closed by client disconnect.
        }
      };

      try {
        const saved = await answerArticleQuestion(db, {
          userId: user.id,
          article,
          history,
          model,
          question,
          signal: abortController.signal,
          onDelta: (text) => enqueue("delta", { text }),
        });

        enqueue("done", {
          item: {
            id: saved.id,
            question: saved.question,
            answer: saved.answer,
            model: saved.model,
            createdAt: saved.createdAt.toISOString(),
            ...(admin
              ? {
                  servedModel: saved.servedModel,
                  costUsd: saved.costUsd,
                  durationMs: saved.durationMs,
                }
              : {}),
          },
        });
      } catch (error) {
        if (!abortController.signal.aborted) {
          const message =
            error instanceof SummaryError
              ? translateError(tErrors, error.storedMessage)
              : translateError(
                  tErrors,
                  errorMessage("job.unexpected", { detail: error instanceof Error ? error.message : String(error) }),
                );
          enqueue("error", { error: message });
        }
      } finally {
        request.signal.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      }
    },
    cancel() {
      abortController.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
