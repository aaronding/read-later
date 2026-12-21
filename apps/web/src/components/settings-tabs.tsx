"use client";

import { useEffect, useRef, useState } from "react";
import { useTabIndicator } from "./use-tab-indicator";

export type SettingsTab = "general" | "read" | "words" | "admin";

const READ_HASHES = new Set([
  "#ai-models-heading",
  "#newsletter-heading",
  "#folders-heading",
  "#offline-heading",
  "#export-heading",
]);

const WORDS_HASHES = new Set(["#wordbook-model-heading"]);

interface SettingsTabsProps {
  initialTab: SettingsTab;
  labels: {
    nav: string;
    general: string;
    read: string;
    words: string;
    admin?: string;
  };
  general: React.ReactNode;
  read: React.ReactNode;
  words: React.ReactNode;
  admin?: React.ReactNode;
}

export function SettingsTabs({ initialTab, labels, general, read, words, admin }: SettingsTabsProps) {
  const [active, setActive] = useState<SettingsTab>(initialTab);
  const tablistRef = useRef<HTMLDivElement>(null);
  const indicator = useTabIndicator(tablistRef, active);

  useEffect(() => {
    setActive(initialTab);
  }, [initialTab]);

  // If someone arrives with a section hash that lives in another tab (e.g. /settings#export-heading),
  // switch to that tab and scroll to the section.
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash) return;
    const targetTab: SettingsTab | null = READ_HASHES.has(hash)
      ? "read"
      : WORDS_HASHES.has(hash)
        ? "words"
        : null;
    if (targetTab && targetTab !== active) {
      setActive(targetTab);
      requestAnimationFrame(() => {
        document.getElementById(hash.slice(1))?.scrollIntoView();
      });
    }
  }, [active]);

  function selectTab(tab: SettingsTab) {
    setActive(tab);
    const nextUrl = tab === "general" ? "/settings" : `/settings?tab=${tab}`;
    window.history.replaceState(null, "", nextUrl);
  }

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: "general", label: labels.general },
    { id: "read", label: labels.read },
    { id: "words", label: labels.words },
    ...(admin && labels.admin ? [{ id: "admin" as const, label: labels.admin }] : []),
  ];

  const panel =
    active === "read"
      ? read
      : active === "words"
        ? words
        : active === "admin" && admin
          ? admin
          : general;

  return (
    <>
      <div
        ref={tablistRef}
        className={`admin-tabs${indicator.visible ? " has-indicator" : ""}`}
        role="tablist"
        aria-label={labels.nav}
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`settings-tab-${tab.id}`}
            aria-selected={active === tab.id}
            aria-controls={`settings-panel-${tab.id}`}
            className={active === tab.id ? "active" : undefined}
            onClick={() => selectTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
        <span
          className={`tab-indicator${indicator.ready ? " ready" : ""}`}
          aria-hidden="true"
          style={{
            transform: `translateX(${indicator.left}px)`,
            width: `${indicator.width}px`,
            opacity: indicator.visible ? 1 : 0,
          }}
        />
      </div>
      <div
        key={active}
        className="animate-content"
        role="tabpanel"
        id={`settings-panel-${active}`}
        aria-labelledby={`settings-tab-${active}`}
      >
        {panel}
      </div>
    </>
  );
}
