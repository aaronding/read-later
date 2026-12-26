import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArticleQA } from "@/components/article-qa";
import { ArticleStatus, isBusy } from "@/components/article-status";
import { AutoRefresh } from "@/components/auto-refresh";
import { FolderMenu } from "@/components/folder-menu";
import { KeepOfflineButton } from "@/components/keep-offline";
import { LocalDate } from "@/components/local-date";
import { MarkOpened } from "@/components/mark-opened";
import { ReaderActions } from "@/components/reader-actions";
import { FloatingBack } from "@/components/reader-navigation";
import { SiteIcon } from "@/components/site-icon";
import { SummaryCard } from "@/components/summary-card";
import { SummaryReveal } from "@/components/summary-reveal";
import { SuggestedTags } from "@/components/suggested-tags";
import { SummaryTranslations } from "@/components/summary-translations";
import { modelLabel } from "@/config/models";
import { getDb } from "@/db";
import { storedMessageText } from "@/i18n/stored-message";
import { getAllowance } from "@/lib/allowance";
import { isAdmin, requireUser } from "@/lib/auth";
import { displayHostname } from "@/lib/favicon";
import { listFolders } from "@/lib/folders";
import { getArticle, shownSummary } from "@/lib/library";
import { getCatalogLabelMap } from "@/lib/model-catalog";
import { listArticleQuestions, qaLimitForUser } from "@/lib/qa";
import { readerBack } from "@/lib/reader-origin";
import { getSettings } from "@/lib/settings";
import { listTranslations, translationRunsLeft } from "@/lib/translations";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const loadArticle = cache((userId: string, id: string) => getArticle(getDb(), userId, id));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const user = await requireUser();
  const [found, t] = await Promise.all([loadArticle(user.id, (await params).id), getTranslations("Reader")]);
  return { title: found?.article.title ?? t("titleFallback") };
}

export default async function ReaderPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { from } = await searchParams;
  const user = await requireUser(`/articles/${id}`);
  const admin = isAdmin(user);
  const db = getDb();
  const [found, folders, questions, settings, modelLabels] = await Promise.all([
    loadArticle(user.id, id),
    listFolders(db, user.id),
    listArticleQuestions(db, user.id, id),
    getSettings(db, user.id),
    getCatalogLabelMap(db),
  ]);
  if (!found) notFound();
  const { article } = found;
  const back = readerBack(from, Boolean(article.archivedAt));
  const folderName = folders.find((folder) => folder.id === article.folderId)?.name ?? null;
  const summary = shownSummary(article, found.summaries);
  const ready = summary?.status === "ready" ? summary : undefined;
  const translations = ready ? await listTranslations(db, user.id, ready.id) : [];
  const runsLeft = ready ? await translationRunsLeft(db, ready.id) : 0;
  const allowance = await getAllowance(db, user.id);
  const chosen = found.summaries.find((row) => row.model === article.summaryModel);
  const busy =
    isBusy(article.status, chosen?.status ?? null) ||
    found.summaries.some((row) => isBusy("ready", row.status)) ||
    translations.some((row) => isBusy("ready", row.status));
  // New work (a translation asked for) starts the refreshing afresh, even after it gave up.
  const work = [...found.summaries, ...translations]
    .filter((row) => isBusy("ready", row.status))
    .map((row) => row.id)
    .join(",");
  // Longer than any summary takes: something went wrong, so offer Retry.
  const stale = Boolean(chosen && isBusy("ready", chosen.status) && Date.now() - chosen.updatedAt.getTime() > 10 * 60_000);
  const [t, tCommon, tErrors] = await Promise.all([
    getTranslations("Reader"),
    getTranslations("Common"),
    getTranslations("Errors"),
  ]);

  return (
    <article className="reader">
      <MarkOpened id={article.id} alreadyRead={Boolean(article.readAt)} />
      <AutoRefresh key={work} active={busy} />
      <FloatingBack href={back.href} label={t("backTo", { list: back.list })} />

      <header className="reader-header">
        <div className="meta">
          <span className="site-name">
            <SiteIcon url={article.url} />
            <span>{article.siteName || displayHostname(article.url)}</span>
          </span>
          {article.author && <span>{article.author}</span>}
          {article.publishedAt && (
            <span>
              <LocalDate value={article.publishedAt} />
            </span>
          )}
          {article.readingMinutes ? <span>{tCommon("minRead", { minutes: article.readingMinutes })}</span> : null}
          {article.previewOnly && <span className="badge warn">{tCommon("previewOnly")}</span>}
          {/^https?:/i.test(article.url) && (
            <a href={article.url} target="_blank" rel="noopener noreferrer">
              {t("openOriginal")}
            </a>
          )}
          <KeepOfflineButton articleId={article.id} />
        </div>
        <h1 lang={article.lang ?? undefined}>{article.title || article.url}</h1>
        <ReaderActions article={article} folderName={folderName} back={back.href} />
      </header>

      {article.previewOnly && (
        <div className="notice warn">
          {t.rich("previewNotice", {
            strong: (chunks) => <strong>{chunks}</strong>,
            reason: storedMessageText(tErrors, article.previewReasonMessage, article.previewReason) ?? "",
            safari: "Safari",
          })}
        </div>
      )}

      <ArticleStatus
        id={article.id}
        status={article.status}
        error={article.error}
        errorMessage={article.errorMessage}
        summaryStatus={chosen?.status ?? null}
        summaryError={chosen?.error ?? null}
        summaryErrorMessage={chosen?.errorMessage ?? null}
        hasSummary={Boolean(ready)}
        stale={stale}
      />

      <SummaryReveal ready={Boolean(ready)}>
        {ready ? (
          <SummaryCard
            summary={ready}
            admin={admin}
            translations={
              <SummaryTranslations
                summary={ready}
                translations={translations}
                runsLeft={runsLeft}
                paused={allowance.reached}
                modelLabels={modelLabels}
              />
            }
          >
            <SuggestedTags articleId={article.id} userId={user.id} suggestions={ready.suggestedTags ?? []} />
          </SummaryCard>
        ) : (
          article.status === "ready" &&
          found.summaries.length === 0 && <p className="muted small">{t("noSummary")}</p>
        )}
      </SummaryReveal>

      {article.textContent?.trim() && (
        <ArticleQA
          articleId={article.id}
          initialQuestions={questions.map((row) => ({
            id: row.id,
            question: row.question,
            answer: row.answer,
            model: row.model,
            createdAt: row.createdAt.toISOString(),
            ...(admin
              ? {
                  servedModel: row.servedModel,
                  costUsd: row.costUsd,
                  durationMs: row.durationMs,
                }
              : {}),
          }))}
          qaModelName={modelLabels[settings.qaModel] ?? modelLabel(settings.qaModel)}
          modelLabels={modelLabels}
          limit={qaLimitForUser(user.email)}
          paused={allowance.reached}
          admin={admin}
        />
      )}

      {article.contentHtml ? (
        <div
          className="prose"
          lang={article.lang ?? undefined}
          // Sanitized with DOMPurify before it was stored.
          dangerouslySetInnerHTML={{ __html: article.contentHtml }}
        />
      ) : (
        article.status === "ready" && (
          <p className="muted">
            {article.excerpt && <>{article.excerpt} </>}
            {t.rich(article.excerpt ? "openTheOriginal" : "noReadableCopy", {
              link: (chunks) => (
                <a href={article.url} target="_blank" rel="noopener noreferrer">
                  {chunks}
                </a>
              ),
            })}
          </p>
        )
      )}

      <footer className="reader-footer">
        <div className="meta">
          <span>{tCommon.rich("savedOn", { date: () => <LocalDate value={article.savedAt} /> })}</span>
          {/^https?:/i.test(article.url) && (
            <a href={article.url} target="_blank" rel="noopener noreferrer">
              {t("openOriginal")}
            </a>
          )}
          <KeepOfflineButton articleId={article.id} />
        </div>
        <ReaderActions article={article} folderName={folderName} back={back.href} />
        <FolderMenu articleId={article.id} current={article.folderId} folders={folders} />
      </footer>
    </article>
  );
}
