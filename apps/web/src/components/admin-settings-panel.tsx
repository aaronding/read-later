import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { AdminModelsPanel } from "@/components/admin-models-panel";
import { AdminSubtabs, type AdminSection } from "@/components/admin-subtabs";
import { LocalDate } from "@/components/local-date";
import { formatCost, formatDuration } from "@/components/summary-card";
import { PROVIDER_LABELS, modelLabel, type ModelProvider } from "@/config/models";
import { getDb } from "@/db";
import { monthlyLimitUsd } from "@/lib/allowance";
import { listFeedback } from "@/lib/feedback";
import {
  getDefaultFeaturesByModel,
  getModelDefaults,
  getModelHistory,
  getUserSelectionCounts,
  listCatalogModels,
} from "@/lib/model-catalog";
import {
  USAGE_PERIODS,
  databaseSizeBytes,
  modelUsageReport,
  usageReport,
  type ModelUsageReportRow,
  type UsagePeriod,
  type UsageReportRow,
} from "@/lib/usage";

type Formatter = Awaited<ReturnType<typeof getFormatter>>;
type SummaryTranslator = Awaited<ReturnType<typeof getTranslations<"Summary">>>;

const MB = 1024 * 1024;
/** Neon's free tier holds 1 GB; warn from 80% on. */
const DB_FREE_TIER_BYTES = 1024 * MB;

function formatTotalTime(ms: number, t: SummaryTranslator, format: Formatter): string {
  if (ms < 60_000) return formatDuration(ms, t, format);
  if (ms < 3_600_000) return format.number(ms / 60_000, { style: "unit", unit: "minute", maximumFractionDigits: 0 });
  return format.number(ms / 3_600_000, { style: "unit", unit: "hour", maximumFractionDigits: 1 });
}

function providerName(provider: ModelProvider | "other", otherLabel: string): string {
  return provider === "other" ? otherLabel : PROVIDER_LABELS[provider];
}

export async function AdminSettingsPanel({
  initialSection,
  period,
}: {
  initialSection: AdminSection;
  period: UsagePeriod;
}) {
  const db = getDb();
  const [
    usageRows,
    modelUsageRows,
    dbBytes,
    catalogModels,
    defaults,
    defaultFeaturesByModel,
    selectionCounts,
    history,
    feedbackRows,
    t,
    tSummary,
    format,
    locale,
  ] = await Promise.all([
    usageReport(db, period),
    modelUsageReport(db, period),
    databaseSizeBytes(db),
    listCatalogModels(db),
    getModelDefaults(db),
    getDefaultFeaturesByModel(db),
    getUserSelectionCounts(db),
    getModelHistory(db),
    listFeedback(db),
    getTranslations("Admin"),
    getTranslations("Summary"),
    getFormatter(),
    getLocale(),
  ]);

  const periods = new Map<string, UsageReportRow[]>();
  for (const row of usageRows) {
    const key = row.start.toISOString();
    periods.set(key, [...(periods.get(key) ?? []), row]);
  }
  const modelsByPeriod = new Map<string, ModelUsageReportRow[]>();
  for (const row of modelUsageRows) {
    const key = row.start.toISOString();
    modelsByPeriod.set(key, [...(modelsByPeriod.get(key) ?? []), row]);
  }
  const label = (start: Date) => {
    if (period === "week") return t("usage.weekOf", { date: format.dateTime(start, { dateStyle: "medium", timeZone: "UTC" }) });
    const text = format.dateTime(start, period === "month" ? { year: "numeric", month: "long", timeZone: "UTC" } : { year: "numeric", timeZone: "UTC" });
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  };
  const cost = (
    row: Pick<UsageReportRow, "costUsd" | "unpricedAnswers" | "summaries" | "translations" | "questions" | "transcriptions">,
  ) => {
    const answers = row.summaries + row.translations + row.questions + row.transcriptions;
    return (
      <>
        {formatCost(row.unpricedAnswers === answers ? null : row.costUsd, tSummary, format)}
        {row.unpricedAnswers > 0 && row.unpricedAnswers < answers && (
          <div className="muted small">{t("usage.unpriced", { count: row.unpricedAnswers })}</div>
        )}
      </>
    );
  };
  const limitShare = (row: UsageReportRow) => {
    const limit = monthlyLimitUsd(row.email);
    if (limit === null) return t("usage.noLimit");
    return t("usage.ofLimit", { share: limit === 0 ? 1 : Math.floor((row.chargedUsd / limit) * 100) / 100 });
  };
  const dbShare = dbBytes !== null ? dbBytes / DB_FREE_TIER_BYTES : null;

  const usagePanel = (
    <>
      {dbBytes !== null && dbShare !== null && (
        <section className="card" aria-labelledby="db-size-heading">
          <h2 id="db-size-heading">{t("usage.databaseHeading")}</h2>
          <div className="allowance">
            <p>
              {t("usage.databaseSize", {
                used: format.number(dbBytes / MB, { maximumFractionDigits: 1 }),
                share: dbShare,
              })}
            </p>
            <progress max={100} value={Math.min(100, dbShare * 100)} />
          </div>
        </section>
      )}
      <nav className="usage-periods" aria-label={t("usage.periodsLabel")}>
        {USAGE_PERIODS.map((option) => (
          <Link
            key={option}
            href={`/settings?tab=admin&period=${option}`}
            aria-current={option === period ? "page" : undefined}
          >
            {t("usage.period", { period: option })}
          </Link>
        ))}
      </nav>
      <p className="muted small">{t("usage.range", { period })}</p>
      {periods.size === 0 && <p className="muted">{t("usage.empty", { period })}</p>}
      {[...periods].map(([key, users]) => {
        const total = users.reduce(
          (sum, row) => ({
            summaries: sum.summaries + row.summaries,
            translations: sum.translations + row.translations,
            questions: sum.questions + row.questions,
            transcriptions: sum.transcriptions + row.transcriptions,
            inputTokens: sum.inputTokens + row.inputTokens,
            outputTokens: sum.outputTokens + row.outputTokens,
            costUsd: sum.costUsd + row.costUsd,
            unpricedAnswers: sum.unpricedAnswers + row.unpricedAnswers,
            durationMs: sum.durationMs + row.durationMs,
          }),
          {
            summaries: 0,
            translations: 0,
            questions: 0,
            transcriptions: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            unpricedAnswers: 0,
            durationMs: 0,
          },
        );
        const models = modelsByPeriod.get(key) ?? [];
        const providerTotals = new Map<ModelProvider | "other", { costUsd: number; answers: number; unpricedAnswers: number }>();
        for (const row of models) {
          const prev = providerTotals.get(row.provider) ?? { costUsd: 0, answers: 0, unpricedAnswers: 0 };
          providerTotals.set(row.provider, {
            costUsd: prev.costUsd + row.costUsd,
            answers: prev.answers + row.summaries + row.translations + row.questions + row.transcriptions,
            unpricedAnswers: prev.unpricedAnswers + row.unpricedAnswers,
          });
        }
        const headingId = `usage-${key}`;
        return (
          <section key={key} className="card" aria-labelledby={headingId}>
            <h2 id={headingId}>{label(users[0]!.start)}</h2>
            <div className="usage-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{t("usage.user")}</th>
                    <th scope="col">{t("usage.answers")}</th>
                    <th scope="col">{t("usage.tokens")}</th>
                    <th scope="col">{t("usage.cost")}</th>
                    <th scope="col">{t("usage.time")}</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((row) => (
                    <tr key={row.userId}>
                      <th scope="row">
                        {row.name}
                        <div className="muted small">{row.email}</div>
                      </th>
                      <td>
                        {format.number(row.summaries + row.translations + row.questions + row.transcriptions)}
                        <div className="muted small">
                          {t("usage.answersDetail", {
                            summaries: row.summaries,
                            translations: row.translations,
                            questions: row.questions,
                            transcriptions: row.transcriptions,
                          })}
                        </div>
                      </td>
                      <td>
                        {format.number(row.inputTokens)} / {format.number(row.outputTokens)}
                      </td>
                      <td>
                        {cost(row)}
                        {period === "month" && <div className="muted small">{limitShare(row)}</div>}
                      </td>
                      <td>{formatTotalTime(row.durationMs, tSummary, format)}</td>
                    </tr>
                  ))}
                </tbody>
                {users.length > 1 && (
                  <tfoot>
                    <tr>
                      <th scope="row">{t("usage.total")}</th>
                      <td>{format.number(total.summaries + total.translations + total.questions + total.transcriptions)}</td>
                      <td>
                        {format.number(total.inputTokens)} / {format.number(total.outputTokens)}
                      </td>
                      <td>{cost(total)}</td>
                      <td>{formatTotalTime(total.durationMs, tSummary, format)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {models.length > 0 && (
              <>
                <h3 className="usage-subheading">{t("usage.byModel")}</h3>
                {providerTotals.size > 1 && (
                  <p className="muted small">
                    {[...providerTotals].map(([provider, summary], index) => (
                      <span key={provider}>
                        {index > 0 ? " · " : ""}
                        {providerName(provider, t("usage.otherProvider"))}:{" "}
                        {formatCost(summary.unpricedAnswers === summary.answers ? null : summary.costUsd, tSummary, format)}
                      </span>
                    ))}
                  </p>
                )}
                <div className="usage-table">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">{t("usage.model")}</th>
                        <th scope="col">{t("usage.answers")}</th>
                        <th scope="col">{t("usage.tokens")}</th>
                        <th scope="col">{t("usage.cost")}</th>
                        <th scope="col">{t("usage.time")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {models.map((row) => {
                        const catalogLabel = catalogModels.find((m) => m.id === row.model)?.label;
                        return (
                        <tr key={row.model}>
                          <th scope="row">
                            {catalogLabel ?? modelLabel(row.model)}
                            <div className="muted small">{providerName(row.provider, t("usage.otherProvider"))}</div>
                          </th>
                          <td>
                            {format.number(row.summaries + row.translations + row.questions + row.transcriptions)}
                            <div className="muted small">
                              {t("usage.answersDetail", {
                                summaries: row.summaries,
                                translations: row.translations,
                                questions: row.questions,
                                transcriptions: row.transcriptions,
                              })}
                            </div>
                          </td>
                          <td>
                            {format.number(row.inputTokens)} / {format.number(row.outputTokens)}
                          </td>
                          <td>{cost(row)}</td>
                          <td>{formatTotalTime(row.durationMs, tSummary, format)}</td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        );
      })}
    </>
  );

  const modelsPanel = (
    <AdminModelsPanel
      models={catalogModels}
      defaults={defaults}
      defaultFeaturesByModel={defaultFeaturesByModel}
      selectionCounts={selectionCounts}
      history={history}
    />
  );

  const feedbackPanel = (
    <div style={{ maxWidth: "42rem" }}>
      {feedbackRows.length === 0 && <p className="muted">{t("feedback.empty")}</p>}
      {feedbackRows.map((row) => (
        <section key={row.id} className="card feedback-item">
          <p className="meta">
            <span>
              {t.rich("feedback.from", {
                name: row.name,
                email: () => <a href={`mailto:${row.email}`}>{row.email}</a>,
              })}
            </span>
            <LocalDate value={row.createdAt} />
          </p>
          <p className="feedback-message">{row.message}</p>
        </section>
      ))}
    </div>
  );

  return (
    <AdminSubtabs
      initialSection={initialSection}
      usage={usagePanel}
      models={modelsPanel}
      feedback={feedbackPanel}
    />
  );
}
