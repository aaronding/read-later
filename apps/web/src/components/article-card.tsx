import { useTranslations } from "next-intl";
import Link from "next/link";
import type { SerializedArticleItem } from "@/app/api/read/route";
import { archiveAction, favoriteAction } from "@/app/actions";
import { displayHostname } from "@/lib/favicon";
import type { ArticleListItem, LibraryView } from "@/lib/library";
import { articleHref } from "@/lib/reader-origin";
import { ArticleStatus } from "./article-status";
import { ArchiveIcon, InboxIcon, StarIcon } from "./icons";
import { KeptBadge } from "./keep-offline";
import { LocalDate } from "./local-date";
import { SiteIcon } from "./site-icon";
import { SubmitButton } from "./submit-button";

/** An article in a list. `from` is the list's address, which the reader goes back to. */
export function ArticleCard({
  item,
  from,
  view,
  onMutate,
  justAdded = false,
  justSummarized = false,
  removing = false,
}: {
  item: ArticleListItem | SerializedArticleItem;
  from: string;
  view?: LibraryView;
  onMutate?: (options?: { removedId?: string }) => void;
  justAdded?: boolean;
  justSummarized?: boolean;
  removing?: boolean;
}) {
  const t = useTranslations("Common");
  const title = item.title || displayHostname(item.url);
  return (
    <li className={`wb-card-slot${justAdded ? " wb-card-added" : ""}${removing ? " wb-card-removing" : ""}`}>
      <div className="wb-card-slot-inner">
        <div className={`card article-card${item.readAt ? "" : " unread"}${justSummarized ? " article-card-summarized" : ""}`}>
          <h2>
            <Link href={articleHref(item.id, from)}>{title}</Link>
          </h2>
          <div className="meta">
            <span className="site-name">
              <SiteIcon url={item.url} />
              <span>{item.siteName || displayHostname(item.url)}</span>
            </span>
            {item.readingMinutes ? <span>{t("minRead", { minutes: item.readingMinutes })}</span> : null}
            <span>{t.rich("savedOn", { date: () => <LocalDate value={item.savedAt} /> })}</span>
            {item.previewOnly && <span className="badge warn">{t("previewOnly")}</span>}
            {item.favorite && <span className="badge accent">{t("favoriteBadge")}</span>}
            {item.folderName && <span className="badge">{item.folderName}</span>}
            <KeptBadge articleId={item.id} />
          </div>
          {item.tldr && (
            <div className={`wb-card-slot${justSummarized ? " wb-card-added" : ""}`}>
              <div className="wb-card-slot-inner">
                <p className="tldr">{item.tldr}</p>
              </div>
            </div>
          )}
      <ArticleStatus
        id={item.id}
        status={item.status}
        error={item.error}
        errorMessage={item.errorMessage}
        summaryStatus={item.summaryStatus}
        summaryError={item.summaryError}
        summaryErrorMessage={item.summaryErrorMessage}
        hasSummary={Boolean(item.tldr)}
        onRetry={onMutate ? () => onMutate() : undefined}
      />
      <div className="card-actions">
        <form
          action={async (formData) => {
            await archiveAction(formData);
            const nextArchived = !item.archivedAt;
            const leavesView = (nextArchived && view === "inbox") || (!nextArchived && view === "archive");
            onMutate?.(leavesView ? { removedId: item.id } : undefined);
          }}
          className="inline-form"
        >
          <input type="hidden" name="id" value={item.id} />
          <input type="hidden" name="archived" value={item.archivedAt ? "false" : "true"} />
          <SubmitButton className="button small ghost">
            {item.archivedAt ? <InboxIcon /> : <ArchiveIcon />}
            {item.archivedAt ? t("moveToInbox") : t("archiveAction")}
          </SubmitButton>
        </form>
        <form
          action={async (formData) => {
            await favoriteAction(formData);
            const leavesView = item.favorite && view === "favorites";
            onMutate?.(leavesView ? { removedId: item.id } : undefined);
          }}
          className="inline-form"
        >
          <input type="hidden" name="id" value={item.id} />
          <input type="hidden" name="favorite" value={item.favorite ? "false" : "true"} />
          <SubmitButton className="button small ghost">
            <StarIcon filled={item.favorite} />
            {item.favorite ? t("unfavorite") : t("favorite")}
          </SubmitButton>
        </form>
      </div>
        </div>
      </div>
    </li>
  );
}
