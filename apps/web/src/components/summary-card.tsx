import { useFormatter, useTranslations, type createFormatter, type createTranslator } from "next-intl";
import type { Summary } from "@/db/schema";
import type { Messages } from "@/i18n/messages";

/** A translator for the Summary namespace, from getTranslations("Summary") or useTranslations("Summary"). */
export type SummaryTranslator = ReturnType<typeof createTranslator<Messages, "Summary">>;
/** A formatter in the app's language, from getFormatter() or useFormatter(). */
export type Formatter = ReturnType<typeof createFormatter>;

/** An estimated cost in US dollars, in the app's language. */
export function formatCost(cost: number | null, t: SummaryTranslator, format: Formatter): string {
  if (cost === null) return t("costUnknown");
  const digits = cost < 0.01 ? 4 : 3;
  return format.number(cost, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatDuration(ms: number | null, t: SummaryTranslator, format: Formatter): string {
  if (ms === null) return "–";
  // One decimal under ten seconds, kept even when it is zero ("2.0 s").
  const digits = ms < 10_000 ? 1 : 0;
  return t("duration", {
    seconds: format.number(ms / 1000, { minimumFractionDigits: digits, maximumFractionDigits: digits }),
  });
}

/** A TL;DR and key points, a summary's or a translation's, marked with their language. */
export function SummaryText({ lang, tldr, keyPoints }: { lang: string | null; tldr: string | null; keyPoints: string[] | null }) {
  return (
    <div className="summary-body" lang={lang ?? undefined}>
      <p className="tldr">{tldr}</p>
      {keyPoints && keyPoints.length > 0 && (
        <ul>
          {keyPoints.map((point, index) => (
            <li key={index}>{point}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SummaryBody({ summary }: { summary: Summary }) {
  return <SummaryText lang={summary.language} tldr={summary.tldr} keyPoints={summary.keyPoints} />;
}

export function SummaryCard({
  summary,
  translations,
  children,
  admin = false,
}: {
  summary: Summary;
  /** The summary's translations, right under its text. */
  translations?: React.ReactNode;
  /** Extra content under the summary, such as suggested tags. */
  children?: React.ReactNode;
  /** Shows the cost and duration for admins. */
  admin?: boolean;
}) {
  const t = useTranslations("Summary");
  const format = useFormatter();
  return (
    <section className="card summary" aria-labelledby="summary-heading">
      <h2 id="summary-heading">
        <span>{t("heading")}</span>
      </h2>
      <SummaryBody summary={summary} />
      {summary.partial && (
        <p className="notice warn small">
          {summary.totalChars && summary.inputChars && summary.inputChars < summary.totalChars
            ? t("partialShare", { share: summary.inputChars / summary.totalChars })
            : t("partialSaved")}
        </p>
      )}
      {translations}
      {children}
      {/* Cost and duration are shown for admins (ADMIN_EMAILS). */}
      {admin && (
        <div className="summary-footer">
          <span>
            {formatCost(summary.costUsd, t, format)} · {formatDuration(summary.durationMs, t, format)}
            {summary.servedModel && summary.servedModel !== summary.model
              ? ` · ${t("answeredBy", { model: summary.servedModel })}`
              : ""}
          </span>
        </div>
      )}
    </section>
  );
}
