"use client";

import { useEffect, useState } from "react";

export type AdminSection = "usage" | "models" | "feedback";

interface AdminSubtabsProps {
  initialSection: AdminSection;
  usage: React.ReactNode;
  models: React.ReactNode;
  feedback: React.ReactNode;
}

export function AdminSubtabs({ initialSection, usage, models, feedback }: AdminSubtabsProps) {
  const [section, setSection] = useState<AdminSection>(initialSection);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  function selectSection(next: AdminSection) {
    setSection(next);
    const url = new URL(window.location.href);
    url.pathname = "/settings";
    url.searchParams.set("tab", "admin");
    if (next === "usage") {
      url.searchParams.delete("section");
    } else {
      url.searchParams.set("section", next);
      url.searchParams.delete("period");
    }
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }

  const sections: Array<{ id: AdminSection; label: string }> = [
    { id: "usage", label: "Usage" },
    { id: "models", label: "AI models" },
    { id: "feedback", label: "Feedback" },
  ];

  const panel = section === "models" ? models : section === "feedback" ? feedback : usage;

  return (
    <div className="usage">
      <div className="admin-subtabs">
        <div className="subtabs" role="tablist" aria-label="Admin sections">
          {sections.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={section === item.id}
              className={section === item.id ? "active" : undefined}
              onClick={() => selectSection(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div key={section} className="animate-content">
        {panel}
      </div>
    </div>
  );
}
