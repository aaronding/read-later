"use client";

import { useTranslations } from "next-intl";
import { RefreshIcon, SpinnerIcon } from "./icons";

/**
 * Compact icon button placed right before Sort in Read & Words toolbars.
 * Replaces the refresh icon with a spinner while refreshing or revalidating.
 */
export function RefreshButton({
  busy,
  onRefresh,
}: {
  busy: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations("Common");
  return (
    <button
      type="button"
      className="button small icon-only toolbar-refresh-button"
      onClick={onRefresh}
      disabled={busy}
      aria-busy={busy}
      aria-label={t("refresh")}
      title={t("refresh")}
    >
      {busy ? <SpinnerIcon size={18} /> : <RefreshIcon size={18} />}
    </button>
  );
}
