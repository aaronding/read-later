"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { WordStatus } from "@/db/schema";
import { fuzzyMatches } from "@/lib/fuzzy";
import { getWordsCache, isWordsStale, saveWordsSnapshot, setWordsCache } from "@/lib/swr-cache";
import type { SerializedWordEntry } from "@/lib/wordbook";
import type { WordLookupResult } from "@/lib/wordbook-ai";
import { DEFAULT_WORDBOOK_PREFS, speakWord, type WordbookPrefs } from "@/lib/wordbook-prefs";
import { CheckIcon, PlusIcon, ReviewIcon, TrashIcon, VolumeIcon } from "./icons";
import { RefreshButton } from "./refresh-button";
import { SortMenu, type SortDirection } from "./sort-menu";

const WORD_SORT_OPTIONS = [
  { value: "date", label: "Date" },
  { value: "lookups", label: "Lookups" },
  { value: "term", label: "Word" },
] as const;
export type WordSortField = (typeof WORD_SORT_OPTIONS)[number]["value"];
export type WordsView = "all" | WordStatus;

function wordsHref(opts: {
  view?: WordsView;
  tag?: string | null;
  sort?: WordSortField;
  dir?: SortDirection;
  q?: string;
}): string {
  const params = new URLSearchParams();
  if (opts.view && opts.view !== "all") params.set("view", opts.view);
  if (opts.q?.trim()) params.set("q", opts.q.trim());
  if (opts.tag) params.set("tag", opts.tag);
  if (opts.sort && opts.dir && !(opts.sort === "date" && opts.dir === "desc")) {
    params.set("sort", opts.sort);
    params.set("dir", opts.dir);
  }
  const qs = params.toString();
  return qs ? `/words?${qs}` : "/words";
}

function NoteIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function FollowUpIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function KnownIcon({ known }: { known: boolean }) {
  return known ? (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  ) : (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.5 2.5 2.5 4.5-5" />
    </svg>
  );
}

function renderPronunciation(
  word: { term: string; ipaUs?: string | null; ipaUk?: string | null; respelling?: string | null },
  prefs: WordbookPrefs,
) {
  const ipa = prefs.accent === "en-GB" ? (word.ipaUk ?? word.ipaUs) : (word.ipaUs ?? word.ipaUk);
  const hasIpa = Boolean(ipa);
  if (prefs.phoneticFormat === "off" && !hasIpa) return null;
  const showIpa = (prefs.phoneticFormat === "both" || prefs.phoneticFormat === "ipa") && ipa;
  const showRespell =
    (prefs.phoneticFormat === "both" || prefs.phoneticFormat === "respelling") && word.respelling;
  if (!showIpa && !showRespell && !hasIpa) return null;
  return (
    <span className="wb-phonetic">
      {showIpa && <span className="wb-ipa">{ipa}</span>}
      {showRespell && <span className="wb-respell">{word.respelling}</span>}
      {hasIpa && (
        <button
          type="button"
          className="button small ghost wb-speak"
          onClick={(e) => {
            e.stopPropagation();
            speakWord(word.term, prefs.accent);
          }}
          aria-label={`Pronounce ${word.term}`}
          title={`Pronounce (${prefs.accent === "en-GB" ? "UK" : "US"})`}
        >
          <VolumeIcon />
        </button>
      )}
    </span>
  );
}

export function WordbookView({
  initialWords,
  initialPrefs,
  initialQuery,
  initialView,
  initialTag,
  initialSort,
  initialDir,
}: {
  initialWords?: SerializedWordEntry[];
  initialPrefs?: WordbookPrefs;
  initialQuery?: string;
  initialView?: WordsView;
  initialTag?: string | null;
  initialSort?: WordSortField;
  initialDir?: SortDirection;
} = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [prefs, setPrefs] = useState<WordbookPrefs>(() => {
    if (initialPrefs) return initialPrefs;
    return getWordsCache()?.data.prefs ?? DEFAULT_WORDBOOK_PREFS;
  });
  const [words, setWords] = useState<SerializedWordEntry[]>(() => {
    if (initialWords) return initialWords;
    return getWordsCache()?.data.words ?? [];
  });
  const [loaded, setLoaded] = useState<boolean>(() => Boolean(initialWords || getWordsCache()));
  const [refreshing, setRefreshing] = useState(false);

  // Seed client cache from SSR props on mount.
  useEffect(() => {
    if (initialWords && initialPrefs && !getWordsCache()) {
      setWordsCache({ words: initialWords, prefs: initialPrefs });
    }
  }, [initialWords, initialPrefs]);

  const fetchWords = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/words", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { words: SerializedWordEntry[]; settings: WordbookPrefs };
      setWordsCache({ words: data.words, prefs: data.settings });
      setWords(data.words);
      setPrefs(data.settings);
      setLoaded(true);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const entry = getWordsCache();
    if (entry) {
      setWords(entry.data.words);
      setPrefs(entry.data.prefs);
      setLoaded(true);
      if (isWordsStale()) {
        void fetchWords();
      }
    } else {
      void fetchWords();
    }
  }, [fetchWords]);

  function updateWords(updater: (prev: SerializedWordEntry[]) => SerializedWordEntry[]) {
    setWords((prev) => {
      const next = updater(prev);
      saveWordsSnapshot(next);
      return next;
    });
  }

  const effectiveQuery = searchParams.get("q") ?? initialQuery ?? "";
  const urlView = searchParams.get("view");
  const resolvedView: WordsView =
    urlView === "learning" || urlView === "known" ? urlView : initialView ?? "all";
  const resolvedTag = searchParams.get("tag") || initialTag || null;
  const urlSort = searchParams.get("sort");
  const urlDir = searchParams.get("dir");
  const resolvedSort: WordSortField =
    urlSort === "lookups" || urlSort === "term" ? urlSort : initialSort ?? "date";
  const resolvedDir: SortDirection =
    urlDir === "asc" || urlDir === "desc" ? urlDir : initialDir ?? (resolvedSort === "term" ? "asc" : "desc");

  const [input, setInput] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [questionPreview, setQuestionPreview] = useState<Extract<WordLookupResult, { kind: "question" }> | null>(null);

  const [statusFilter, setStatusFilter] = useState<WordsView>(resolvedView);
  const [tagFilter, setTagFilter] = useState<string | null>(resolvedTag);
  const [sortBy, setSortBy] = useState<WordSortField>(resolvedSort);
  const [sortDir, setSortDir] = useState<SortDirection>(resolvedDir);

  useEffect(() => {
    setStatusFilter(resolvedView);
  }, [resolvedView]);

  useEffect(() => {
    setTagFilter(resolvedTag);
  }, [resolvedTag]);

  useEffect(() => {
    setSortBy(resolvedSort);
    setSortDir(resolvedDir);
  }, [resolvedSort, resolvedDir]);

  function updateUrl(next: { view?: WordsView; tag?: string | null; sort?: WordSortField; dir?: SortDirection }) {
    const href = wordsHref({
      view: next.view ?? statusFilter,
      tag: "tag" in next ? next.tag : tagFilter,
      sort: next.sort ?? sortBy,
      dir: next.dir ?? sortDir,
      q: effectiveQuery,
    });
    window.history.replaceState(null, "", href);
  }
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [openFollowUpId, setOpenFollowUpId] = useState<string | null>(null);
  const [askingFollowUpId, setAskingFollowUpId] = useState<string | null>(null);
  const [followUpDrafts, setFollowUpDrafts] = useState<Record<string, string>>({});
  const [followUpReplies, setFollowUpReplies] = useState<
    Record<string, { id: string; q: string; a: string; addedToNote?: boolean }[]>
  >({});

  // Triage-style review mode
  const [reviewing, setReviewing] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [lookupOpen, setLookupOpen] = useState(false);
  const [topbarSlot, setTopbarSlot] = useState<HTMLElement | null>(null);
  const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null);
  const lookupInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTopbarSlot(document.getElementById("topbar-action-slot"));
    setTabsSlot(document.getElementById("tabs-action-slot"));
  }, []);

  useEffect(() => {
    if (lookupOpen) {
      lookupInputRef.current?.focus();
    }
  }, [lookupOpen]);

  const learningWords = useMemo(() => words.filter((w) => w.status === "learning"), [words]);
  const knownCount = words.length - learningWords.length;

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of words) {
      for (const tag of w.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [words]);

  const filteredWords = useMemo(() => {
    const q = effectiveQuery.trim();
    const list = words.filter((w) => {
      if (statusFilter !== "all" && w.status !== statusFilter) return false;
      if (tagFilter && !w.tags.includes(tagFilter)) return false;
      if (q) {
        if (
          !fuzzyMatches(q, [
            w.term,
            w.meaning,
            w.secondLangGloss,
            w.secondLangNote,
            w.note,
            w.sourceTitle,
            ...w.tags,
          ])
        ) {
          return false;
        }
      }
      return true;
    });

    const mul = sortDir === "asc" ? 1 : -1;
    if (sortBy === "lookups") {
      return [...list].sort((a, b) => (a.lookupCount - b.lookupCount) * mul);
    }
    if (sortBy === "term") {
      return [...list].sort((a, b) => a.term.localeCompare(b.term) * mul);
    }
    return [...list].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) * mul);
  }, [words, statusFilter, tagFilter, effectiveQuery, sortBy, sortDir]);

  async function handleLookup(overrideText?: string) {
    const text = (overrideText ?? input).trim();
    if (!text || lookingUp) return;
    if (overrideText !== undefined) setInput(overrideText);
    setLookingUp(true);
    setLookupError(null);
    try {
      const res = await fetch("/api/words/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: text, autoSave: true }),
      });
      const data = (await res.json()) as {
        result?: WordLookupResult;
        savedEntry?: SerializedWordEntry;
        error?: string;
      };
      if (!res.ok || !data.result) {
        throw new Error(data.error || "Lookup failed");
      }
      if (data.result.kind === "question") {
        setQuestionPreview(data.result);
        if (effectiveQuery.trim()) window.history.replaceState(null, "", "/words");
      } else if (data.savedEntry) {
        const saved = data.savedEntry;
        updateWords((prev) => [saved, ...prev.filter((w) => w.id !== saved.id)]);
        setExpandedId(saved.id);
        setQuestionPreview(null);
        setInput("");
        if (effectiveQuery.trim()) window.history.replaceState(null, "", "/words");
      }
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : "Lookup failed");
    } finally {
      setLookingUp(false);
    }
  }

  async function patchWord(
    id: string,
    patch: { status?: WordStatus; note?: string; reviewed?: boolean },
  ) {
    const res = await fetch(`/api/words/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { entry: SerializedWordEntry };
    updateWords((prev) => prev.map((w) => (w.id === id ? data.entry : w)));
    return data.entry;
  }

  async function toggleStatus(word: SerializedWordEntry) {
    const nextStatus: WordStatus = word.status === "learning" ? "known" : "learning";
    updateWords((prev) => prev.map((w) => (w.id === word.id ? { ...w, status: nextStatus } : w)));
    const updated = await patchWord(word.id, { status: nextStatus });
    if (!updated) {
      updateWords((prev) => prev.map((w) => (w.id === word.id ? { ...w, status: word.status } : w)));
    }
  }

  async function deleteWord(id: string) {
    const previous = words;
    setConfirmDeleteId(null);
    updateWords((prev) => prev.filter((w) => w.id !== id));
    if (expandedId === id) setExpandedId(null);
    const res = await fetch(`/api/words/${id}`, { method: "DELETE" });
    if (!res.ok) {
      updateWords(() => previous);
    }
  }

  function startEditNote(word: SerializedWordEntry) {
    setEditingNoteId(word.id);
    setNoteDraft(word.note);
  }

  async function saveEditNote(id: string) {
    setSavingNoteId(id);
    const trimmed = noteDraft.trim();
    const updated = await patchWord(id, { note: trimmed });
    setSavingNoteId(null);
    if (updated) {
      setEditingNoteId(null);
      setNoteDraft("");
    }
  }

  async function deleteNote(id: string) {
    setSavingNoteId(id);
    await patchWord(id, { note: "" });
    setSavingNoteId(null);
    if (editingNoteId === id) {
      setEditingNoteId(null);
      setNoteDraft("");
    }
  }

  async function appendReplyToNote(word: SerializedWordEntry, replyId: string) {
    const reply = (followUpReplies[word.id] ?? []).find((r) => r.id === replyId);
    if (!reply || reply.addedToNote) return;
    const snippet = `Q: ${reply.q}\n${reply.a}`;
    const nextNote = word.note.trim() ? `${word.note.trim()}\n\n${snippet}` : snippet;
    const updated = await patchWord(word.id, { note: nextNote });
    if (updated) {
      setFollowUpReplies((prev) => ({
        ...prev,
        [word.id]: (prev[word.id] ?? []).map((r) => (r.id === replyId ? { ...r, addedToNote: true } : r)),
      }));
    }
  }

  async function handleFollowUp(word: SerializedWordEntry) {
    const q = (followUpDrafts[word.id] ?? "").trim();
    if (!q || askingFollowUpId) return;
    setAskingFollowUpId(word.id);
    try {
      const res = await fetch("/api/words/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wordId: word.id, question: q }),
      });
      const data = (await res.json()) as { answer?: string; error?: string };
      if (!res.ok || !data.answer) {
        throw new Error(data.error || "Could not get answer");
      }
      const reply = { id: `r-${Date.now()}`, q, a: data.answer };
      setFollowUpReplies((prev) => ({ ...prev, [word.id]: [...(prev[word.id] ?? []), reply] }));
      setFollowUpDrafts((prev) => ({ ...prev, [word.id]: "" }));
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : "Could not get follow-up answer");
    } finally {
      setAskingFollowUpId(null);
    }
  }

  // Review mode screen (Triage-style)
  if (reviewing) {
    const queue = learningWords;
    const current = queue[reviewIndex];

    return (
      <section className="wb-review">
        <div className="page-title">
          <div className="page-title-main">
            <h1>Review</h1>
            <span className="muted small">
              {queue.length === 0
                ? "All caught up"
                : `${Math.min(reviewIndex + 1, queue.length)} of ${queue.length} learning`}
            </span>
          </div>
          <button
            type="button"
            className="button small"
            onClick={() => {
              setReviewing(false);
              setRevealed(false);
              setConfirmDeleteId(null);
            }}
          >
            Back to Words
          </button>
        </div>

        {!current ? (
          <div className="card wb-review-card">
            <p className="empty">Nice work — you’ve reviewed all learning words.</p>
            <div className="wb-review-actions">
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  setReviewIndex(0);
                  setRevealed(false);
                  setReviewing(false);
                }}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="card wb-review-card">
            <div className="wb-review-top">
              <div>
                <h2 className="wb-review-term">{current.term}</h2>
                <div className="meta">
                  {renderPronunciation(current, prefs)}
                  {current.register && <span>{current.register}</span>}
                  {current.lookupCount > 1 && <span>looked up {current.lookupCount}×</span>}
                </div>
              </div>
            </div>

            {current.contextSentence && (
              <blockquote className="wb-context">
                “{current.contextSentence}”
                {current.sourceTitle && <span className="muted small"> — {current.sourceTitle}</span>}
              </blockquote>
            )}

            {!revealed ? (
              <div className="wb-review-reveal">
                <button type="button" className="button primary" onClick={() => setRevealed(true)}>
                  Reveal meaning
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    void patchWord(current.id, { reviewed: true });
                    setConfirmDeleteId(null);
                    setRevealed(false);
                    setReviewIndex((i) => i + 1);
                  }}
                >
                  Next
                </button>
              </div>
            ) : (
              <div className="wb-review-answer">
                {prefs.secondLangEnabled && (current.secondLangGloss || current.secondLangNote) && (
                  <div className="wb-second-lang-row">
                    {current.secondLangGloss && (
                      <span className="wb-gloss-pill">{current.secondLangGloss}</span>
                    )}
                    {current.secondLangNote && (
                      <span className="wb-second-note muted">{current.secondLangNote}</span>
                    )}
                  </div>
                )}
                <p className="wb-meaning">{current.meaning}</p>
                {current.examples.length > 0 && (
                  <ul className="wb-examples">
                    {current.examples.map((ex, i) => (
                      <li key={i}>{ex}</li>
                    ))}
                  </ul>
                )}

                <div className="wb-review-actions">
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => {
                      void patchWord(current.id, { reviewed: true });
                      setConfirmDeleteId(null);
                      setRevealed(false);
                      setReviewIndex((i) => i + 1);
                    }}
                  >
                    Next
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      void patchWord(current.id, { status: "known", reviewed: true });
                      updateWords((prev) =>
                        prev.map((w) => (w.id === current.id ? { ...w, status: "known" } : w)),
                      );
                      setConfirmDeleteId(null);
                      setRevealed(false);
                      setReviewIndex((i) => (i >= queue.length - 1 ? 0 : i));
                    }}
                  >
                    <CheckIcon />
                    <span>Mark known</span>
                  </button>
                  {confirmDeleteId === current.id ? (
                    <span className="wb-delete-confirm">
                      <span className="muted small">Delete?</span>
                      <button
                        type="button"
                        className="button ghost danger"
                        onClick={() => {
                          void deleteWord(current.id);
                          setRevealed(false);
                          setReviewIndex((i) => (i >= queue.length - 1 ? 0 : i));
                        }}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        className="button ghost"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="button ghost danger"
                      onClick={() => setConfirmDeleteId(current.id)}
                    >
                      <TrashIcon />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="wb-page">
      {topbarSlot &&
        createPortal(
          <button
            type="button"
            className="button topbar-action-button"
            disabled={learningWords.length === 0}
            aria-label={`Review (${learningWords.length})`}
            title={`Review (${learningWords.length})`}
            onClick={() => {
              setReviewIndex(0);
              setRevealed(false);
              setReviewing(true);
            }}
          >
            <ReviewIcon size={18} />
            {learningWords.length > 0 && (
              <span className="topbar-action-dot" aria-hidden="true" />
            )}
          </button>,
          topbarSlot,
        )}
      {tabsSlot &&
        createPortal(
          <>
            <form
              className="tabs-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleLookup();
              }}
            >
              <label htmlFor="wb-lookup-inline" className="visually-hidden">
                Look up a word, phrase, or ask a question
              </label>
              <input
                id="wb-lookup-inline"
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Look up a word, phrase, or ask…"
                autoComplete="off"
                required
                disabled={lookingUp}
              />
              <button type="submit" className="button primary" disabled={lookingUp}>
                {lookingUp ? "…" : "Look up"}
              </button>
            </form>
            <button
              type="button"
              className={`button small tinted tabs-action tabs-mobile-toggle${lookupOpen ? " active" : ""}`}
              aria-expanded={lookupOpen}
              aria-controls="wb-lookup-panel"
              onClick={() => setLookupOpen((v) => !v)}
            >
              <PlusIcon size={14} />
              <span>Look up</span>
            </button>
          </>,
          tabsSlot,
        )}
      {/* Smart quick-add / ask bar (mobile expandable panel) */}
      {lookupOpen && (
        <form
          id="wb-lookup-panel"
          className="sticky-capture capture-panel wb-lookup-form"
          onKeyDown={(e) => {
            if (e.key === "Escape") setLookupOpen(false);
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void handleLookup();
          }}
        >
          <div className="add-url">
            <label htmlFor="wb-lookup" className="visually-hidden">
              Look up a word, phrase, or ask a question
            </label>
            <input
              ref={lookupInputRef}
              id="wb-lookup"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Look up a word, phrase, or ask a question…"
              autoComplete="off"
              required
              disabled={lookingUp}
            />
            <button type="submit" className="button primary" disabled={lookingUp}>
              {lookingUp ? "Looking up…" : "Look up"}
            </button>
            <button
              type="button"
              className="button ghost small capture-cancel"
              onClick={() => setLookupOpen(false)}
              aria-label="Cancel"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {lookupError && (
        <p className="form-message capture-feedback status error" role="alert">
          {lookupError}
        </p>
      )}

      {/* Inline AI answer card (when user asks a question instead of a word) */}
      {questionPreview && (
        <div className="card wb-preview">
          <div className="wb-preview-header">
            <span className="badge accent">AI Answer</span>
            <button type="button" className="button small ghost" onClick={() => setQuestionPreview(null)}>
              Dismiss
            </button>
          </div>
          <p className="wb-preview-q">{questionPreview.query}</p>
          <p className="wb-meaning">{questionPreview.answer}</p>
          {questionPreview.suggestedTerms.length > 0 && (
            <div className="wb-suggest-row">
              <span className="muted small">Look up & save:</span>
              {questionPreview.suggestedTerms.map((term) => (
                <button
                  key={term}
                  type="button"
                  className="chip"
                  disabled={lookingUp}
                  onClick={() => void handleLookup(term)}
                >
                  + {term}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Unified header row matching Read: segmented sub-tabs on left; Sort on right */}
      <div className="page-title">
        <div className="page-title-main">
          <div className="subtabs" role="group" aria-label="Filter by status">
            <button
              type="button"
              className={statusFilter === "all" ? "active" : undefined}
              onClick={() => {
                setStatusFilter("all");
                updateUrl({ view: "all" });
              }}
            >
              All
            </button>
            <button
              type="button"
              className={statusFilter === "learning" ? "active" : undefined}
              onClick={() => {
                setStatusFilter("learning");
                updateUrl({ view: "learning" });
              }}
            >
              Learning
            </button>
            <button
              type="button"
              className={statusFilter === "known" ? "active" : undefined}
              onClick={() => {
                setStatusFilter("known");
                updateUrl({ view: "known" });
              }}
            >
              Known
            </button>
          </div>
          {effectiveQuery.trim() && (
            <span className="muted small">
              Matching “{effectiveQuery.trim()}” ·{" "}
              <button
                type="button"
                className="link-button"
                onClick={() => window.history.replaceState(null, "", wordsHref({ view: statusFilter }))}
              >
                Clear
              </button>
            </span>
          )}
        </div>
        <div className="page-title-actions">
          <RefreshButton busy={refreshing} onRefresh={() => void fetchWords()} />
          <SortMenu
            label="Sort words"
            value={sortBy}
            dir={sortDir}
            options={WORD_SORT_OPTIONS}
            onChange={(nextField, nextDir) => {
              setSortBy(nextField);
              setSortDir(nextDir);
              updateUrl({ sort: nextField, dir: nextDir });
            }}
          />
        </div>
      </div>

      {/* Tag chips */}
      {words.length > 0 && allTags.length > 0 && (
        <nav className="filters" aria-label="Filter by tag">
          {allTags.map(([tag, count]) => (
            <button
              key={tag}
              type="button"
              className={`chip${tagFilter === tag ? " active" : ""}`}
              onClick={() => {
                const nextTag = tagFilter === tag ? null : tag;
                setTagFilter(nextTag);
                updateUrl({ tag: nextTag });
              }}
            >
              #{tag} <span className="muted">{count}</span>
            </button>
          ))}
        </nav>
      )}

      {/* Word list */}
      {!loaded ? (
        <p className="empty muted">Loading…</p>
      ) : words.length === 0 ? (
        <p className="empty">
          Your Wordbook is empty. Type any English word, phrase, or question above — or highlight text while reading an article.
        </p>
      ) : filteredWords.length === 0 ? (
        <p className="empty">No words match your filter.</p>
      ) : (
        <ul className="article-list">
          {filteredWords.map((word) => {
            const expanded = expandedId === word.id;
            const replies = followUpReplies[word.id] ?? [];
            return (
              <li
                key={word.id}
                className={`card wb-card${word.status === "learning" ? " learning" : ""}${expanded ? " expanded" : ""}`}
              >
                <div
                  className="wb-card-summary"
                  role="button"
                  tabIndex={0}
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : word.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setExpandedId(expanded ? null : word.id);
                    }
                  }}
                >
                  <div className="wb-card-top">
                    <div className="wb-term-line">
                      <h2 className="wb-term">{word.term}</h2>
                      {renderPronunciation(word, prefs)}
                    </div>
                    <div className="wb-card-right">
                      <span className={`badge${word.status === "learning" ? " accent" : ""}`}>
                        {word.status === "learning" ? "Learning" : "Known"}
                      </span>
                    </div>
                  </div>

                  <p className={`wb-meaning-line${expanded ? "" : " clamp"}`}>{word.meaning}</p>

                  <div className="meta">
                    {word.register && <span>{word.register}</span>}
                    {word.tags.map((tag) => (
                      <span key={tag}>#{tag}</span>
                    ))}
                    {word.sourceTitle &&
                      (word.articleId ? (
                        <Link
                          href={`/articles/${word.articleId}`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          from “{word.sourceTitle}”
                        </Link>
                      ) : (
                        <span>from “{word.sourceTitle}”</span>
                      ))}
                    {word.lookupCount > 1 && <span>looked up {word.lookupCount}×</span>}
                  </div>
                </div>

                {expanded && (
                  <div className="wb-card-detail">
                    {prefs.secondLangEnabled && (word.secondLangGloss || word.secondLangNote) && (
                      <div className="wb-second-lang-row">
                        {word.secondLangGloss && (
                          <span className="wb-gloss-pill">{word.secondLangGloss}</span>
                        )}
                        {word.secondLangNote && (
                          <span className="wb-second-note muted">{word.secondLangNote}</span>
                        )}
                      </div>
                    )}

                    {word.contextSentence && (
                      <blockquote className="wb-context">
                        “{word.contextSentence}”
                        {word.sourceTitle && (
                          <span className="muted small"> — {word.sourceTitle}</span>
                        )}
                      </blockquote>
                    )}

                    {word.examples.length > 0 && (
                      <div className="wb-section">
                        <h3 className="wb-section-title">Examples</h3>
                        <ul className="wb-examples">
                          {word.examples.map((ex, i) => (
                            <li key={i}>{ex}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {(word.contrast || word.collocations.length > 0) && (
                      <div className="wb-section">
                        {word.contrast && <p className="wb-contrast small">{word.contrast}</p>}
                        {word.collocations.length > 0 && (
                          <div className="wb-collocations">
                            <span className="muted small">Patterns:</span>
                            {word.collocations.map((col) => (
                              <span key={col} className="badge">
                                {col}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Personal note body/editor (no redundant heading) */}
                    {editingNoteId === word.id ? (
                      <div className="wb-note-editor">
                        <textarea
                          rows={3}
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          placeholder="Add a memory hook, nuance, or where you heard it…"
                          autoFocus
                        />
                        <div className="wb-note-editor-actions">
                          <button
                            type="button"
                            className="button small primary"
                            disabled={savingNoteId === word.id}
                            onClick={() => void saveEditNote(word.id)}
                          >
                            {savingNoteId === word.id ? "Saving…" : "Save note"}
                          </button>
                          <button
                            type="button"
                            className="button small ghost"
                            onClick={() => {
                              setEditingNoteId(null);
                              setNoteDraft("");
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : word.note ? (
                      <div className="wb-note-block">
                        <p className="wb-note-body">{word.note}</p>
                        <div className="wb-note-actions">
                          <button
                            type="button"
                            className="link-button small"
                            onClick={() => startEditNote(word)}
                          >
                            Edit note
                          </button>
                          <button
                            type="button"
                            className="link-button small wb-danger-link"
                            disabled={savingNoteId === word.id}
                            onClick={() => void deleteNote(word.id)}
                          >
                            Delete note
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* Follow-up replies & input */}
                    {replies.length > 0 && (
                      <div className="wb-section">
                        {replies.map((item) => (
                          <div key={item.id} className="wb-qa-item">
                            <p className="small">
                              <strong>Q:</strong> {item.q}
                            </p>
                            <p className="small muted">{item.a}</p>
                            <div className="wb-qa-actions">
                              <button
                                type="button"
                                className="link-button small"
                                disabled={item.addedToNote}
                                onClick={() => void appendReplyToNote(word, item.id)}
                              >
                                {item.addedToNote ? "✓ Added to note" : "+ Add to note"}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {openFollowUpId === word.id && (
                      <form
                        className="add-url wb-followup-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleFollowUp(word);
                        }}
                      >
                        <input
                          type="text"
                          value={followUpDrafts[word.id] ?? ""}
                          onChange={(e) =>
                            setFollowUpDrafts((prev) => ({ ...prev, [word.id]: e.target.value }))
                          }
                          placeholder={`Ask about "${word.term}" (e.g. formal or casual?)…`}
                          disabled={askingFollowUpId === word.id}
                          autoFocus
                        />
                        <button
                          type="submit"
                          className="button small"
                          disabled={
                            !(followUpDrafts[word.id] ?? "").trim() || askingFollowUpId === word.id
                          }
                        >
                          {askingFollowUpId === word.id ? "Asking…" : "Ask"}
                        </button>
                        <button
                          type="button"
                          className="button small ghost"
                          onClick={() => setOpenFollowUpId(null)}
                        >
                          Cancel
                        </button>
                      </form>
                    )}

                    {/* Compact footer: 1 row on both desktop and mobile (short labels on phones) */}
                    <div className="wb-card-footer">
                      {((!word.note && editingNoteId !== word.id) || openFollowUpId !== word.id) && (
                        <>
                          <div className="wb-inline-links">
                            {!word.note && editingNoteId !== word.id && (
                              <button
                                type="button"
                                className="button small ghost"
                                aria-label="Add note"
                                title="Add note"
                                onClick={() => startEditNote(word)}
                              >
                                <NoteIcon />
                                <span className="wb-label-full">Add note</span>
                                <span className="wb-label-short">Note</span>
                              </button>
                            )}
                            {openFollowUpId !== word.id && (
                              <button
                                type="button"
                                className="button small ghost"
                                aria-label="Ask follow-up"
                                title="Ask follow-up"
                                onClick={() => setOpenFollowUpId(word.id)}
                              >
                                <FollowUpIcon />
                                <span className="wb-label-full">Ask follow-up</span>
                                <span className="wb-label-short">Ask</span>
                              </button>
                            )}
                          </div>
                          <span className="wb-footer-sep" aria-hidden="true" />
                        </>
                      )}
                      <div className="wb-footer-actions">
                        <button
                          type="button"
                          className="button small ghost"
                          aria-label={word.status === "learning" ? "Mark known" : "Move to learning"}
                          title={word.status === "learning" ? "Mark known" : "Move to learning"}
                          onClick={() => void toggleStatus(word)}
                        >
                          <KnownIcon known={word.status === "known"} />
                          <span className="wb-label-full">
                            {word.status === "learning" ? "Mark known" : "Move to learning"}
                          </span>
                          <span className="wb-label-short">
                            {word.status === "learning" ? "Known" : "Learn"}
                          </span>
                        </button>
                        {confirmDeleteId === word.id ? (
                          <span className="wb-delete-confirm">
                            <span className="muted small">Delete?</span>
                            <button
                              type="button"
                              className="button small ghost danger"
                              onClick={() => void deleteWord(word.id)}
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              className="button small ghost"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="button small ghost danger"
                            aria-label="Delete word"
                            title="Delete"
                            onClick={() => setConfirmDeleteId(word.id)}
                          >
                            <TrashIcon />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
