"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Wraps the article summary on the reader page so that when an article finishes
 * summarizing in place (ready: false -> true), the summary card expands open
 * smoothly instead of popping in abruptly.
 */
export function SummaryReveal({ ready, children }: { ready: boolean; children: React.ReactNode }) {
  const wasReadyRef = useRef(ready);
  const [justReady, setJustReady] = useState(false);

  useEffect(() => {
    if (!wasReadyRef.current && ready) {
      setJustReady(true);
      const timer = window.setTimeout(() => setJustReady(false), 1000);
      wasReadyRef.current = true;
      return () => window.clearTimeout(timer);
    }
    wasReadyRef.current = ready;
  }, [ready]);

  if (!ready) return <>{children}</>;

  return (
    <div className={`wb-card-slot${justReady ? " wb-card-added" : ""}`}>
      <div className="wb-card-slot-inner">{children}</div>
    </div>
  );
}
