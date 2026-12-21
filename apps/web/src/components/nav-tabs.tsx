"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useRef } from "react";
import { originList } from "@/lib/reader-origin";
import { BackLink } from "./reader-navigation";
import { useTabIndicator } from "./use-tab-indicator";

const ARTICLE_PREFIXES = ["/read", "/inbox", "/favorites", "/archive", "/triage", "/articles/"];

function TabIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

function ArticlesIcon() {
  return (
    <TabIcon>
      <path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
      <path d="M8 9h8" />
      <path d="M8 13h8" />
      <path d="M8 17h5" />
    </TabIcon>
  );
}

function WordsIcon() {
  return (
    <TabIcon>
      <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
      <path d="M9.5 11.5 12 6.5l2.5 5" />
      <path d="M10.3 10h3.4" />
    </TabIcon>
  );
}

const TABS = [
  { href: "/read", label: "articles", icon: ArticlesIcon },
  { href: "/words", label: "words", icon: WordsIcon },
] as const;

export function NavTabs() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const t = useTranslations("Library");
  const tCommon = useTranslations("Common");
  // In the reader, Articles stays marked and goes back to the list it was opened from.
  const origin = pathname.startsWith("/articles/") ? originList(searchParams.get("from")) : null;
  const inArticles = ARTICLE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const inWorkspace = pathname === "/read" || pathname === "/words";
  const navRef = useRef<HTMLElement>(null);
  const activeKey = origin ? "articles" : inArticles ? "articles" : pathname.startsWith("/words") ? "words" : "";
  const indicator = useTabIndicator(navRef, activeKey);

  return (
    <nav
      ref={navRef}
      className={`tabs${indicator.visible ? " has-indicator" : ""}`}
      aria-label={t("sectionsLabel")}
    >
      {TABS.map((tab) => {
        const Icon = tab.icon;
        if (tab.label === "articles" && origin) {
          return (
            <BackLink key={tab.href} href={origin.href} data-origin="">
              <Icon />
              {tCommon(tab.label)}
            </BackLink>
          );
        }
        const active = tab.label === "articles" ? inArticles : pathname.startsWith(tab.href);
        const isWorkspaceTab = tab.href === "/read" || tab.href === "/words";
        return (
          <Link
            key={tab.href}
            href={tab.href}
            prefetch={false}
            aria-current={active ? "page" : undefined}
            onClick={(event) => {
              if (
                inWorkspace &&
                isWorkspaceTab &&
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                event.preventDefault();
                if (pathname !== tab.href || window.location.search) {
                  window.history.pushState(null, "", tab.href);
                }
              }
            }}
          >
            <Icon />
            {tCommon(tab.label)}
          </Link>
        );
      })}
      <div className="tabs-action-slot" id="tabs-action-slot" />
      <span
        className={`tab-indicator${indicator.ready ? " ready" : ""}`}
        aria-hidden="true"
        style={{
          transform: `translateX(${indicator.left}px)`,
          width: `${indicator.width}px`,
          opacity: indicator.visible ? 1 : 0,
        }}
      />
    </nav>
  );
}
