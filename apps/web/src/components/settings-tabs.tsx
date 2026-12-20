"use client";

import { useEffect, useState } from "react";

export type SettingsTab = "general" | "read" | "words";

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
  };
  general: React.ReactNode;
  read: React.ReactNode;
  words: React.ReactNode;
}

export function SettingsTabs({ initialTab, labels, general, read, words }: SettingsTabsProps) {
  const [active, setActive] = useState<SettingsTab>(initialTab);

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
  ];

  const panel = active === "read" ? read : active === "words" ? words : general;

  return (
    <>
      <div className="admin-tabs" role="tablist" aria-label={labels.nav}>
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
      </div>
      <div
        role="tabpanel"
        id={`settings-panel-${active}`}
        aria-labelledby={`settings-tab-${active}`}
      >
        {panel}
      </div>
    </>
  );
}
