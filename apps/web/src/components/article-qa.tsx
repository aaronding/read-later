"use client";

import { useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { modelLabel } from "@/config/models";
import { MAX_QA_QUESTION_CHARS } from "@/lib/summarize/qa-prompt";

export interface ArticleQaItem {
  id: string;
  question: string;
  answer: string;
  model: string;
  createdAt: string;
  servedModel?: string | null;
  costUsd?: number | null;
  durationMs?: number | null;
}

interface Props {
  articleId: string;
  initialQuestions: ArticleQaItem[];
  qaModelName: string;
  limit: number | null;
  paused: boolean;
  admin: boolean;
}

function formatQaCost(cost: number | null | undefined, format: ReturnType<typeof useFormatter>): string | null {
  if (cost === null || cost === undefined) return null;
  const digits = cost < 0.01 ? 4 : 3;
  return format.number(cost, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatQaDuration(ms: number | null | undefined, format: ReturnType<typeof useFormatter>): string | null {
  if (ms === null || ms === undefined) return null;
  const digits = ms < 10_000 ? 1 : 0;
  return `${format.number(ms / 1000, { minimumFractionDigits: digits, maximumFractionDigits: digits })} s`;
}

/**
 * Interactive "Ask this article" Q&A panel in the reader. Streams answers live
 * over SSE, keeps the thread persisted per article in Postgres, and lets the
 * user delete individual Q&As.
 */
export function ArticleQA({ articleId, initialQuestions, qaModelName, limit, paused, admin }: Props) {
  const t = useTranslations("Reader");
  const format = useFormatter();

  const [items, setItems] = useState<ArticleQaItem[]>(initialQuestions);
  const [question, setQuestion] = useState("");
  const [streamingQuestion, setStreamingQuestion] = useState<string | null>(null);
  const [streamingAnswer, setStreamingAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const busy = streamingQuestion !== null;
  const atLimit = limit !== null && items.length >= limit;
  const disabled = busy || paused || atLimit;

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || disabled) return;

    setError(null);
    setStreamingQuestion(trimmed);
    setStreamingAnswer("");
    setQuestion("");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch(`/api/articles/${encodeURIComponent(articleId)}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: trimmed }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        let message = t("qa.failed");
        try {
          const data = (await response.json()) as { error?: unknown };
          if (typeof data.error === "string" && data.error) message = data.error;
        } catch {
          // non-JSON error
        }
        setError(message);
        setQuestion(trimmed);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let currentEvent = "message";
      let completed = false;

      const handleFrame = (eventName: string, dataLine: string) => {
        if (!dataLine) return;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(dataLine) as Record<string, unknown>;
        } catch {
          return;
        }
        if (eventName === "delta" && typeof payload.text === "string") {
          setStreamingAnswer((prev) => prev + payload.text);
        } else if (eventName === "done" && payload.item && typeof payload.item === "object") {
          completed = true;
          const saved = payload.item as ArticleQaItem;
          setItems((prev) => [...prev, saved]);
        } else if (eventName === "error" && typeof payload.error === "string") {
          setError(payload.error);
          setQuestion(trimmed);
        }
      };

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let splitIndex = buffer.indexOf("\n\n");
        while (splitIndex !== -1) {
          const rawBlock = buffer.slice(0, splitIndex);
          buffer = buffer.slice(splitIndex + 2);
          let eventName = currentEvent;
          const dataLines: string[] = [];
          for (const line of rawBlock.split("\n")) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
          }
          handleFrame(eventName, dataLines.join("\n"));
          currentEvent = "message";
          splitIndex = buffer.indexOf("\n\n");
        }
      }

      if (!completed && !controller.signal.aborted) {
        setError((prev) => prev ?? t("qa.failed"));
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== "AbortError") {
        setError(t("qa.failed"));
        setQuestion(trimmed);
      }
    } finally {
      abortRef.current = null;
      setStreamingQuestion(null);
      setStreamingAnswer("");
    }
  }

  function onStop() {
    abortRef.current?.abort();
  }

  async function onDelete(id: string) {
    setDeletingId(id);
    setError(null);
    try {
      const response = await fetch(
        `/api/articles/${encodeURIComponent(articleId)}/questions/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (response.ok) {
        setItems((prev) => prev.filter((item) => item.id !== id));
      } else {
        setError(t("qa.deleteFailed"));
      }
    } catch {
      setError(t("qa.deleteFailed"));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <details className="card article-qa" open={items.length > 0}>
      <summary className="article-qa-header">
        <span className="article-qa-title">{t("qa.heading")}</span>
        <span className="article-qa-meta">
          {items.length > 0 ? t("qa.count", { count: items.length }) : qaModelName}
        </span>
      </summary>

      <div className="article-qa-body">
        {items.length > 0 && (
          <ol className="article-qa-list">
            {items.map((item) => {
              const cost = admin ? formatQaCost(item.costUsd, format) : null;
              const duration = admin ? formatQaDuration(item.durationMs, format) : null;
              return (
                <li key={item.id} className="article-qa-item">
                  <p className="article-qa-question">{item.question}</p>
                  <div className="article-qa-answer">{item.answer}</div>
                  <div className="article-qa-item-footer">
                    <span className="muted small">
                      {modelLabel(item.model)}
                      {cost ? ` · ${cost}` : ""}
                      {duration ? ` · ${duration}` : ""}
                    </span>
                    <button
                      type="button"
                      className="button small ghost"
                      disabled={deletingId === item.id}
                      onClick={() => void onDelete(item.id)}
                    >
                      {t("qa.delete")}
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {streamingQuestion !== null && (
          <div className="article-qa-item article-qa-streaming" aria-live="polite">
            <p className="article-qa-question">{streamingQuestion}</p>
            <div className="article-qa-answer">
              {streamingAnswer || <span className="muted">{t("qa.answering")}</span>}
            </div>
            <div className="article-qa-item-footer">
              <span className="muted small">{qaModelName}</span>
              <button type="button" className="button small ghost" onClick={onStop}>
                {t("qa.stop")}
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="notice error small" role="alert">
            {error}
          </p>
        )}

        {paused ? (
          <p className="muted small">{t("qa.paused")}</p>
        ) : atLimit ? (
          <p className="muted small">{t("qa.limitReached", { max: limit! })}</p>
        ) : (
          <form className="article-qa-form" onSubmit={(event) => void onSubmit(event)}>
            <label htmlFor={`qa-input-${articleId}`} className="visually-hidden">
              {t("qa.inputLabel")}
            </label>
            <input
              id={`qa-input-${articleId}`}
              type="text"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={t("qa.placeholder")}
              maxLength={MAX_QA_QUESTION_CHARS}
              disabled={disabled}
              autoComplete="off"
            />
            <button type="submit" className="button" disabled={disabled || !question.trim()}>
              {busy ? t("qa.answering") : t("qa.ask")}
            </button>
          </form>
        )}
      </div>
    </details>
  );
}
