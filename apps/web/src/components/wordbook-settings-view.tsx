"use client";

import { useState } from "react";
import {
  SECOND_LANGUAGES,
  secondLangShortLabel,
  speakWord,
  type PhoneticFormat,
  type PronunciationAccent,
  type SecondLangCode,
  type WordbookPrefs,
} from "@/lib/wordbook-prefs";
import { VolumeIcon } from "./icons";

const SAMPLE_GLOSS: Record<SecondLangCode, string> = {
  "zh-Hans": "衍生剧 / 衍生产品",
  "zh-Hant": "衍生劇 / 衍生產品",
  ja: "スピンオフ作品",
  fr: "série dérivée",
  es: "serie derivada",
  ko: "스핀오프 / 파생작",
};

export function WordbookSettingsView({
  initialPrefs,
  aiModelSection,
}: {
  initialPrefs: WordbookPrefs;
  aiModelSection?: React.ReactNode;
}) {
  const [prefs, setPrefs] = useState<WordbookPrefs>(initialPrefs);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");

  async function update(patch: Partial<WordbookPrefs>) {
    const previous = prefs;
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    setStatus("saving");
    try {
      const res = await fetch("/api/words/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error("Failed to save");
      const data = (await res.json()) as { settings: WordbookPrefs };
      setPrefs(data.settings);
      setStatus("saved");
      window.setTimeout(() => setStatus((cur) => (cur === "saved" ? "idle" : cur)), 1800);
    } catch {
      setPrefs(previous);
      setStatus("error");
    }
  }

  const spinoffIpa = prefs.accent === "en-GB" ? "/ˈspɪn.ɒf/" : "/ˈspɪn.ɑːf/";
  const ubiquitousIpa = "/juːˈbɪk.wɪ.təs/";

  return (
    <div className="wb-settings">
      {status !== "idle" && (
        <div className="wb-save-status" role="status" aria-live="polite">
          {status === "saving" && <span className="muted small">Saving…</span>}
          {status === "saved" && <span className="muted small">Saved</span>}
          {status === "error" && <span className="status error small">Could not save</span>}
        </div>
      )}

      {/* Second language */}
      <section className="card wb-settings-card" aria-labelledby="wb-second-lang-heading">
        <h2 id="wb-second-lang-heading">Second language</h2>
        <p className="muted small">
          Always explain English terms clearly in English, and optionally add a concise gloss in your preferred second language.
        </p>

        <label className="checkbox">
          <input
            type="checkbox"
            checked={prefs.secondLangEnabled}
            onChange={(e) => void update({ secondLangEnabled: e.target.checked })}
          />
          <span>Show second-language gloss and supplemental note</span>
        </label>

        {prefs.secondLangEnabled && (
          <div className="wb-field">
            <label htmlFor="wb-second-lang" className="wb-section-title">
              Preferred second language
            </label>
            <select
              id="wb-second-lang"
              value={prefs.secondLang}
              onChange={(e) => void update({ secondLang: e.target.value as SecondLangCode })}
            >
              {SECOND_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="wb-live-preview">
          <span className="wb-section-title">Card preview</span>
          <div className="wb-term-line">
            <strong>spinoff</strong>
            {prefs.secondLangEnabled && (
              <span className="wb-gloss-pill">{SAMPLE_GLOSS[prefs.secondLang]}</span>
            )}
          </div>
          <p className="small muted">
            A TV show, movie, or product derived from an existing work.
            {prefs.secondLangEnabled && ` (${secondLangShortLabel(prefs.secondLang)} enabled)`}
          </p>
        </div>
      </section>

      {aiModelSection}

      {/* Pronunciation */}
      <section className="card wb-settings-card" aria-labelledby="wb-pronunciation-heading">
        <h2 id="wb-pronunciation-heading">Pronunciation</h2>
        <p className="muted small">
          Audio uses your browser’s built-in speech synthesis (zero storage, works for full phrases too).
        </p>

        <div className="wb-field">
          <span className="wb-section-title">Voice accent</span>
          <div className="wb-radio-pills" role="radiogroup" aria-label="Voice accent">
            {(
              [
                { value: "en-US", label: "US English" },
                { value: "en-GB", label: "UK English" },
              ] as { value: PronunciationAccent; label: string }[]
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={prefs.accent === opt.value}
                className={`chip${prefs.accent === opt.value ? " active" : ""}`}
                onClick={() => void update({ accent: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wb-field">
          <span className="wb-section-title">Pronunciation display</span>
          <div className="wb-radio-pills" role="radiogroup" aria-label="Pronunciation display">
            {(
              [
                { value: "both", label: "IPA + Respelling" },
                { value: "ipa", label: "IPA only" },
                { value: "respelling", label: "Respelling only" },
                { value: "off", label: "Off" },
              ] as { value: PhoneticFormat; label: string }[]
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={prefs.phoneticFormat === opt.value}
                className={`chip${prefs.phoneticFormat === opt.value ? " active" : ""}`}
                onClick={() => void update({ phoneticFormat: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wb-live-preview">
          <span className="wb-section-title">Pronunciation preview</span>
          <div className="wb-pron-preview-list">
            <div className="wb-pron-preview-row">
              <div>
                <strong>spinoff</strong>
                {prefs.phoneticFormat !== "off" && (
                  <span className="wb-phonetic">
                    {(prefs.phoneticFormat === "both" || prefs.phoneticFormat === "ipa") && (
                      <span className="wb-ipa">{spinoffIpa}</span>
                    )}
                    {(prefs.phoneticFormat === "both" || prefs.phoneticFormat === "respelling") && (
                      <span className="wb-respell">SPIN-off</span>
                    )}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="button small ghost"
                onClick={() => speakWord("spinoff", prefs.accent)}
              >
                <VolumeIcon />
                Test
              </button>
            </div>

            <div className="wb-pron-preview-row">
              <div>
                <strong>ubiquitous</strong>
                {prefs.phoneticFormat !== "off" && (
                  <span className="wb-phonetic">
                    {(prefs.phoneticFormat === "both" || prefs.phoneticFormat === "ipa") && (
                      <span className="wb-ipa">{ubiquitousIpa}</span>
                    )}
                    {(prefs.phoneticFormat === "both" || prefs.phoneticFormat === "respelling") && (
                      <span className="wb-respell">yoo-BIK-wih-tuhs</span>
                    )}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="button small ghost"
                onClick={() => speakWord("ubiquitous", prefs.accent)}
              >
                <VolumeIcon />
                Test
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Reader behavior */}
      <section className="card wb-settings-card" aria-labelledby="wb-reader-lookup-heading">
        <h2 id="wb-reader-lookup-heading">Reader lookup</h2>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={prefs.autoSaveOnDefine}
            onChange={(e) => void update({ autoSaveOnDefine: e.target.checked })}
          />
          <span>
            Auto-save to Words when using <strong>Define</strong> in the article reader (like Kobo’s “My Words”)
          </span>
        </label>
      </section>

      {/* Export */}
      <section className="card wb-settings-card" aria-labelledby="wb-export-heading">
        <h2 id="wb-export-heading">Export</h2>
        <p className="muted small">
          Download your entire Wordbook anytime. CSV opens cleanly in Excel (including Chinese/CJK text).
        </p>
        <div className="wb-radio-pills">
          <a href="/api/words/export?format=csv" className="button small" download>
            Download CSV (Excel)
          </a>
          <a href="/api/words/export?format=markdown" className="button small" download>
            Download Markdown
          </a>
          <a href="/api/words/export?format=json" className="button small" download>
            Download JSON
          </a>
        </div>
      </section>
    </div>
  );
}
