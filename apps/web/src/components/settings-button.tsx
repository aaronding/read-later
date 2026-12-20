"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

function AppGearIcon() {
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

/** Distinct gear with an "A" badge in the corner for Words settings. */
function WordsGearIcon() {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="10.5" cy="11" r="2.6" />
      <path d="M16.9 13.6a1.4 1.4 0 0 0 .28 1.55l.05.05a1.7 1.7 0 0 1-2.4 2.4l-.05-.05a1.4 1.4 0 0 0-1.55-.28 1.4 1.4 0 0 0-.85 1.28v.15a1.7 1.7 0 0 1-3.4 0v-.08a1.4 1.4 0 0 0-.85-1.28 1.4 1.4 0 0 0-1.55.28l-.05.05a1.7 1.7 0 0 1-2.4-2.4l.05-.05a1.4 1.4 0 0 0 .28-1.55 1.4 1.4 0 0 0-1.28-.85H3a1.7 1.7 0 0 1 0-3.4h.08a1.4 1.4 0 0 0 1.28-.85 1.4 1.4 0 0 0-.28-1.55l-.05-.05a1.7 1.7 0 0 1 2.4-2.4l.05.05a1.4 1.4 0 0 0 1.55.28h.07a1.4 1.4 0 0 0 .85-1.28V3a1.7 1.7 0 0 1 3.4 0v.08a1.4 1.4 0 0 0 .85 1.28h.07a1.4 1.4 0 0 0 1.55-.28l.05-.05a1.7 1.7 0 0 1 2.4 2.4l-.05.05a1.4 1.4 0 0 0-.28 1.55v.07a1.4 1.4 0 0 0 1.28.85H18" />
      <circle cx="18.2" cy="18.2" r="4.6" fill="var(--accent)" stroke="var(--surface)" strokeWidth="1.5" />
      <text
        x="18.2"
        y="20.4"
        textAnchor="middle"
        fontSize="6.8"
        fontWeight="700"
        fill="var(--accent-contrast)"
        stroke="none"
        fontFamily="var(--font-ui)"
      >
        A
      </text>
    </svg>
  );
}

/**
 * Context-aware settings icon in the top bar:
 * - On /words*, opens Words settings (/words/settings) with a distinct Words gear.
 * - Everywhere else, opens ReadSooner settings (/settings).
 */
export function SettingsButton() {
  const pathname = usePathname();
  const inWords = pathname.startsWith("/words");
  const href = inWords ? "/words/settings" : "/settings";
  const active = inWords ? pathname.startsWith("/words/settings") : pathname.startsWith("/settings");
  const label = inWords ? "Words settings" : "Settings";

  return (
    <Link
      href={href}
      prefetch={false}
      className={`button settings-icon-button${inWords ? " words-mode" : ""}${active ? " active" : ""}`}
      aria-label={label}
      title={label}
      aria-current={active ? "page" : undefined}
    >
      {inWords ? <WordsGearIcon /> : <AppGearIcon />}
    </Link>
  );
}
