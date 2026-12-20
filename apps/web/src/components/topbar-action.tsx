"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { parseReadView } from "@/lib/reader-origin";
import { TriageIcon } from "./icons";

/**
 * Top-bar action slot that replaces Refresh:
 * - On Read (Inbox view), renders the Triage link icon button directly.
 * - On /words, WordbookView portals its Review icon button (with count badge) here.
 */
export function TopbarAction() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tCommon = useTranslations("Common");
  const showTriage =
    pathname === "/inbox" || (pathname === "/read" && parseReadView(searchParams.get("view")) === "inbox");

  return (
    <div className="topbar-action-slot" id="topbar-action-slot">
      {showTriage && (
        <Link
          href="/triage"
          prefetch={false}
          className="button topbar-action-button"
          aria-label={tCommon("triage")}
          title={tCommon("triage")}
        >
          <TriageIcon size={18} />
        </Link>
      )}
    </div>
  );
}
