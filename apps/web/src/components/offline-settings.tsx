"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { APP_NAME } from "@/config/app";
import { AUTO_KEEP_OPTIONS, isAutoKeepLimit, type AutoKeepLimit, type KeptArticle } from "@/lib/offline/copy";
import {
  canKeep,
  getAutoKeepLimit,
  keptBytes,
  listKept,
  listOfflineActions,
  removeKept,
  setAutoKeepLimit,
  subscribe,
} from "@/lib/offline/store";
import { syncKept } from "@/lib/offline/sync";

const strong = (chunks: React.ReactNode) => <strong>{chunks}</strong>;

/** Settings' Offline reading card: kept count, auto-keep Inbox preference and pending sync state (decisions 155, 162). */
export function OfflineSettings() {
  const t = useTranslations("Offline");
  const format = useFormatter();
  const [supported, setSupported] = useState(false);
  const [articles, setArticles] = useState<KeptArticle[] | null>(null);
  const [autoKeep, setAutoKeep] = useState<AutoKeepLimit>(0);
  const [pendingActions, setPendingActions] = useState(0);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (!canKeep()) return;
    setSupported(true);
    const load = () => {
      Promise.all([listKept(), getAutoKeepLimit(), listOfflineActions()])
        .then(([kept, limit, actions]) => {
          setArticles(kept);
          setAutoKeep(limit);
          setPendingActions(actions.length);
        })
        .catch(() => undefined);
    };
    load();
    return subscribe(load);
  }, []);

  const bytes = articles ? keptBytes(articles) : 0;
  const size =
    bytes < 1_000_000
      ? format.number(Math.max(1, Math.round(bytes / 1000)), { style: "unit", unit: "kilobyte" })
      : format.number(bytes / 1_000_000, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });

  async function onAutoKeepChange(raw: string) {
    const value = Number.parseInt(raw, 10);
    if (!isAutoKeepLimit(value)) return;
    setAutoKeep(value);
    setSyncing(true);
    try {
      await setAutoKeepLimit(value);
      await syncKept();
    } catch {
      // Offline or transient error: the saved choice will sync on the next visit.
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="card" aria-labelledby="offline-heading">
      <h2 id="offline-heading">{t("settings.heading")}</h2>
      <p className="muted">{t.rich("settings.intro", { strong })}</p>
      {articles && <p>{t("settings.count", { count: articles.length, size })}</p>}
      {pendingActions > 0 && <p className="muted small">{t("pendingSync", { count: pendingActions })}</p>}
      {supported && (
        <div className="field">
          <label htmlFor="autoKeepLimit">{t("settings.autoKeepLabel")}</label>
          <select
            id="autoKeepLimit"
            value={String(autoKeep)}
            disabled={syncing}
            onChange={(event) => onAutoKeepChange(event.target.value)}
          >
            {AUTO_KEEP_OPTIONS.map((option) => (
              <option key={option} value={String(option)}>
                {option === 0 ? t("settings.autoKeepOff") : t("settings.autoKeepCount", { count: option })}
              </option>
            ))}
          </select>
          <p className="muted small">{syncing ? t("settings.syncing") : t("settings.autoKeepHelp")}</p>
        </div>
      )}
      <p className="muted small">{t("settings.safari", { app: APP_NAME, iphone: "iPhone", ipad: "iPad", safari: "Safari" })}</p>
      <div className="card-actions">
        <a className="button" href="/offline">
          {t("settings.open")}
        </a>
        {articles && articles.length > 0 && (
          <button
            type="button"
            className="button"
            onClick={() => {
              if (window.confirm(t("settings.removeAllConfirm"))) {
                removeKept(articles.map((article) => article.id)).catch(() => undefined);
              }
            }}
          >
            {t("settings.removeAll")}
          </button>
        )}
      </div>
    </section>
  );
}
