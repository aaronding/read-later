"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";

function GearIcon() {
  return (
    <svg
      width={19}
      height={19}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}

const READ_PREFIXES = ["/read", "/inbox", "/favorites", "/archive", "/triage", "/articles/"];

/** Single settings icon in the top bar that opens the unified Settings page on the relevant tab. */
export function SettingsButton() {
  const pathname = usePathname();
  const tCommon = useTranslations("Common");
  const active = pathname.startsWith("/settings");
  const label = tCommon("settings");
  const href = pathname.startsWith("/words")
    ? "/settings?tab=words"
    : READ_PREFIXES.some((prefix) => pathname.startsWith(prefix))
      ? "/settings?tab=read"
      : "/settings";

  return (
    <Link
      href={href}
      prefetch={false}
      className={`button settings-icon-button${active ? " active" : ""}`}
      aria-label={label}
      title={label}
      aria-current={active ? "page" : undefined}
    >
      <GearIcon />
    </Link>
  );
}
