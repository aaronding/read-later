"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { WordLookupResult } from "@/lib/wordbook-ai";
import { speakWord, type WordbookPrefs } from "@/lib/wordbook-prefs";

type SelectionInfo = {
  text: string;
  context: string;
  articleId: string | null;
  articleTitle: string | null;
  top: number;
  left: number;
};

type SheetMode = "define" | "ask";
type WordResult = Extract<WordLookupResult, { kind: "word" }>;

const ARTICLE_PATH_RE = /^\/articles\/([0-9a-f-]{36})(?:\/|$)/i;

function extractSentence(node: Node | null, selectedText: string): string {
  const block =
    node instanceof Element
      ? node.closest("p, li, blockquote, h1, h2, h3, h4, dd")
      : node?.parentElement?.closest("p, li, blockquote, h1, h2, h3, h4, dd");
  const full = block?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  if (!full || full === selectedText) return "";
  if (full.length <= 260) return full;
  const idx = full.indexOf(selectedText);
  if (idx === -1) return `${full.slice(0, 240)}…`;
  const start = Math.max(0, idx - 90);
  const end = Math.min(full.length, idx + selectedText.length + 110);
  return `${start > 0 ? "…" : ""}${full.slice(start, end).trim()}${end < full.length ? "…" : ""}`;
}

function detectArticleSource(host: Element, pathname: string): { articleId: string | null; articleTitle: string | null } {
  const match = pathname.match(ARTICLE_PATH_RE);
  if (match) {
    const title = document.querySelector(".reader-header h1")?.textContent?.trim() ?? null;
    return { articleId: match[1] ?? null, articleTitle: title };
  }

  // Inside Inbox / Favorites / Archive / Triage article cards
  const card = host.closest(".article-card, .triage-card, .card");
  if (card) {
    const link = card.querySelector<HTMLAnchorElement>('a[href^="/articles/"]');
    const href = link?.getAttribute("href") ?? "";
    const cardMatch = href.match(ARTICLE_PATH_RE);
    const title =
      card.querySelector("h2")?.textContent?.trim() ??
      link?.textContent?.trim() ??
      null;
    if (cardMatch || title) {
      return { articleId: cardMatch?.[1] ?? null, articleTitle: title };
    }
  }

  return { articleId: null, articleTitle: null };
}

/**
 * Floating "Define | Ask AI" selection bubble active across articles (prose,
 * title, summary) and article lists (Inbox, Triage, Favorites, Archive).
 */
export function ReaderSelectionBubble({ prefs }: { prefs: WordbookPrefs }) {
  const pathname = usePathname();
  const disabledRoute =
    pathname.startsWith("/words") ||
    pathname.startsWith("/settings") ||
    pathname.startsWith("/admin");

  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const [sheet, setSheet] = useState<{
    mode: SheetMode;
    text: string;
    context: string;
    articleId: string | null;
    articleTitle: string | null;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [defined, setDefined] = useState<WordResult | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const [askInput, setAskInput] = useState("");
  const [askReply, setAskReply] = useState<string | null>(null);

  // Close sheet/bubble on route change.
  useEffect(() => {
    setSelection(null);
    setSheet(null);
  }, [pathname]);

  useEffect(() => {
    if (disabledRoute) {
      setSelection(null);
      return;
    }

    function readSelection() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelection(null);
        return;
      }
      const text = sel.toString().replace(/\s+/g, " ").trim();
      if (!text || text.length > 400) {
        setSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const container = range.commonAncestorContainer;
      const host = container instanceof Element ? container : container.parentElement;
      if (!host) {
        setSelection(null);
        return;
      }
      // Only activate inside main content, and never inside form controls or our own sheet.
      if (
        !host.closest("main") ||
        host.closest("input, textarea, select, button, .reader-sheet, .reader-bubble")
      ) {
        setSelection(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelection(null);
        return;
      }
      // On touch tablets (e.g. iPad), place below the selection (with clearance for the drag handle)
      // so it avoids iPadOS's "Copy | Look Up" bar above; flip above only near the bottom edge.
      const isCoarsePointer = window.matchMedia("(pointer: coarse)").matches;
      let top: number;
      if (isCoarsePointer && window.innerWidth > 640) {
        const below = rect.bottom + 18;
        top = below + 48 <= window.innerHeight ? below : Math.max(12, rect.top - 54);
      } else {
        top = Math.max(12, rect.top - 50);
      }
      const left = Math.min(Math.max(rect.left + rect.width / 2, 110), window.innerWidth - 110);
      const source = detectArticleSource(host, pathname);
      setSelection({
        text,
        context: extractSentence(container, text),
        articleId: source.articleId,
        articleTitle: source.articleTitle,
        top,
        left,
      });
    }

    function onPointerUp() {
      window.setTimeout(readSelection, 10);
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setSelection(null);
        setSheet(null);
      }
    }

    document.addEventListener("mouseup", onPointerUp);
    document.addEventListener("touchend", onPointerUp);
    document.addEventListener("selectionchange", readSelection);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mouseup", onPointerUp);
      document.removeEventListener("touchend", onPointerUp);
      document.removeEventListener("selectionchange", readSelection);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [disabledRoute, pathname]);

  async function runDefine(info: {
    text: string;
    context: string;
    articleId: string | null;
    articleTitle: string | null;
  }) {
    setLoading(true);
    setError(null);
    setDefined(null);
    setSaved(false);
    try {
      const res = await fetch("/api/words/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: info.text,
          contextSentence: info.context,
          articleId: info.articleId ?? undefined,
          articleTitle: info.articleTitle ?? undefined,
          forceWord: true,
        }),
      });
      const data = (await res.json()) as {
        result?: WordLookupResult;
        autoSaved?: boolean;
        error?: string;
      };
      if (!res.ok || !data.result || data.result.kind !== "word") {
        throw new Error(data.error || "Could not define selection");
      }
      setDefined(data.result);
      if (data.autoSaved) setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not define selection");
    } finally {
      setLoading(false);
    }
  }

  async function runAsk(
    info: { text: string; context: string; articleId: string | null; articleTitle: string | null },
    question: string,
  ) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/words/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: info.articleId ?? undefined,
          articleTitle: info.articleTitle ?? undefined,
          selection: info.text,
          contextSentence: info.context,
          question,
        }),
      });
      const data = (await res.json()) as { answer?: string; error?: string };
      if (!res.ok || !data.answer) {
        throw new Error(data.error || "Could not answer question");
      }
      setAskReply(data.answer);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not answer question");
    } finally {
      setLoading(false);
    }
  }

  function openSheet(mode: SheetMode) {
    if (!selection) return;
    const info = {
      text: selection.text,
      context: selection.context,
      articleId: selection.articleId,
      articleTitle: selection.articleTitle,
    };
    setSheet({ mode, ...info });
    setSelection(null);
    window.getSelection()?.removeAllRanges();

    if (mode === "define") {
      setAskReply(null);
      setAskInput("");
      void runDefine(info);
    } else {
      const defaultQuestion = `What does "${info.text}" mean in this context?`;
      setDefined(null);
      setSaved(false);
      setAskReply(null);
      setAskInput("");
      void runAsk(info, defaultQuestion);
    }
  }

  async function saveDefinedWord() {
    if (!defined || !sheet || saving || saved) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/words", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          term: defined.term,
          ipaUs: defined.ipaUs,
          ipaUk: defined.ipaUk,
          respelling: defined.respelling,
          register: defined.register,
          meaning: defined.meaning,
          secondLangGloss: defined.secondLangGloss,
          secondLangNote: defined.secondLangNote,
          secondLang: defined.secondLang,
          examples: defined.examples,
          contextSentence: sheet.context || null,
          articleId: sheet.articleId,
          sourceTitle: sheet.articleTitle,
          contrast: defined.contrast,
          collocations: defined.collocations,
          tags: defined.tags,
        }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error || "Could not save word");
      }
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save word");
    } finally {
      setSaving(false);
    }
  }

  const ipa = defined
    ? prefs.accent === "en-GB"
      ? (defined.ipaUk ?? defined.ipaUs)
      : (defined.ipaUs ?? defined.ipaUk)
    : null;

  return (
    <>
      {selection && !sheet && (
        <div
          className="reader-bubble"
          role="toolbar"
          aria-label="Selection actions"
          style={{ top: `${selection.top}px`, left: `${selection.left}px` }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button type="button" className="reader-bubble-btn primary" onClick={() => openSheet("define")}>
            Define
          </button>
          <span className="reader-bubble-sep" aria-hidden="true" />
          <button type="button" className="reader-bubble-btn" onClick={() => openSheet("ask")}>
            Ask AI
          </button>
        </div>
      )}

      {sheet && (
        <div className="reader-sheet-backdrop" onClick={() => setSheet(null)}>
          <aside
            className="card reader-sheet"
            role="dialog"
            aria-label={sheet.mode === "define" ? "Define selection" : "Ask AI about selection"}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="wb-preview-header">
              <div className="wb-term-line">
                <span className="badge accent">{sheet.mode === "define" ? "Define" : "Ask AI"}</span>
              </div>
              <button type="button" className="button small ghost" onClick={() => setSheet(null)}>
                Close
              </button>
            </div>

            {error && (
              <p className="status error" role="alert">
                {error}
              </p>
            )}

            {sheet.mode === "define" ? (
              loading ? (
                <p className="status">
                  <span className="spinner" aria-hidden="true" />
                  Defining “{sheet.text}”…
                </p>
              ) : defined ? (
                <>
                  <div className="wb-term-line reader-sheet-term">
                    <strong>{defined.term}</strong>
                    {prefs.phoneticFormat !== "off" && (ipa || defined.respelling) && (
                      <span className="wb-phonetic">
                        {(prefs.phoneticFormat === "both" || prefs.phoneticFormat === "ipa") && ipa && (
                          <span className="wb-ipa">{ipa}</span>
                        )}
                        {(prefs.phoneticFormat === "both" || prefs.phoneticFormat === "respelling") &&
                          defined.respelling && <span className="wb-respell">{defined.respelling}</span>}
                      </span>
                    )}
                    {prefs.secondLangEnabled && defined.secondLangGloss && (
                      <span className="wb-gloss-pill">{defined.secondLangGloss}</span>
                    )}
                    <button
                      type="button"
                      className="button small ghost wb-speak"
                      onClick={() => speakWord(defined.term, prefs.accent)}
                      aria-label={`Pronounce ${defined.term}`}
                    >
                      🔊
                    </button>
                  </div>

                  {defined.register && <span className="muted small">{defined.register}</span>}
                  <p className="wb-meaning">{defined.meaning}</p>
                  {prefs.secondLangEnabled && defined.secondLangNote && (
                    <p className="muted small">{defined.secondLangNote}</p>
                  )}
                  {defined.contrast && <p className="wb-contrast small">{defined.contrast}</p>}

                  {sheet.context && (
                    <blockquote className="wb-context">
                      “{sheet.context}”
                      {sheet.articleTitle && <span className="muted small"> — {sheet.articleTitle}</span>}
                    </blockquote>
                  )}

                  {defined.examples.length > 0 && (
                    <ul className="wb-examples">
                      {defined.examples.map((ex, i) => (
                        <li key={i}>{ex}</li>
                      ))}
                    </ul>
                  )}

                  <div className="card-actions">
                    <button
                      type="button"
                      className={`button small${saved ? "" : " primary"}`}
                      disabled={saving || saved}
                      onClick={() => void saveDefinedWord()}
                    >
                      {saving
                        ? "Saving…"
                        : saved
                          ? "✓ Saved to Words"
                          : defined.existingId
                            ? "Update in Words"
                            : "Save to Words"}
                    </button>
                    <button
                      type="button"
                      className="button small ghost"
                      onClick={() => {
                        setSheet({ ...sheet, mode: "ask" });
                        setAskReply(null);
                        void runAsk(sheet, `Explain "${sheet.text}" in this context.`);
                      }}
                    >
                      Ask follow-up →
                    </button>
                  </div>
                </>
              ) : null
            ) : (
              <>
                <blockquote className="wb-context">“{sheet.text}”</blockquote>
                {loading ? (
                  <p className="status">
                    <span className="spinner" aria-hidden="true" />
                    Thinking…
                  </p>
                ) : (
                  askReply && <p className="wb-meaning">{askReply}</p>
                )}
                <form
                  className="add-url wb-followup-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const q = askInput.trim();
                    if (!q || loading) return;
                    setAskInput("");
                    void runAsk(sheet, q);
                  }}
                >
                  <input
                    type="text"
                    value={askInput}
                    onChange={(e) => setAskInput(e.target.value)}
                    placeholder="Ask a follow-up question…"
                    disabled={loading}
                  />
                  <button type="submit" className="button small primary" disabled={!askInput.trim() || loading}>
                    Ask
                  </button>
                </form>
                <div className="card-actions">
                  <button
                    type="button"
                    className="button small ghost"
                    onClick={() => {
                      setSheet({ ...sheet, mode: "define" });
                      void runDefine(sheet);
                    }}
                  >
                    Define & save to Words
                  </button>
                </div>
              </>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
