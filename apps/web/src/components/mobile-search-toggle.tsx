"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { parseReadView } from "@/lib/reader-origin";

/** Compact magnifying-glass button in the mobile top bar that expands a search overlay. */
export function MobileSearchToggle() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentQuery = searchParams.get("q") ?? "";
  const [open, setOpen] = useState(Boolean(currentQuery));
  const inputRef = useRef<HTMLInputElement>(null);

  const inWords = pathname.startsWith("/words");
  const rawView = searchParams.get("view");
  const view = inWords
    ? rawView === "learning" || rawView === "known"
      ? rawView
      : "all"
    : parseReadView(rawView);
  const action = inWords ? "/words" : "/read";
  const label = inWords ? "Search Words" : "Search Read";
  const keepView = inWords ? view !== "all" : view !== "inbox";

  useEffect(() => {
    setOpen(Boolean(currentQuery));
  }, [pathname, currentQuery]);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  return (
    <>
      <button
        type="button"
        className={`button mobile-search-button${currentQuery ? " active" : ""}`}
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <svg
          width={18}
          height={18}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
      </button>

      {open && (
        <div className="mobile-search-overlay">
          <form
            action={action}
            method="get"
            role="search"
            className="mobile-search-form"
            onSubmit={(e) => {
              const q = inputRef.current?.value.trim() ?? "";
              if (!q) {
                e.preventDefault();
                setOpen(false);
                if (pathname === "/read" || pathname === "/words") {
                  const params = new URLSearchParams();
                  if (keepView) params.set("view", view);
                  const qs = params.toString();
                  window.history.pushState(null, "", qs ? `${action}?${qs}` : action);
                }
                return;
              }
              if (pathname === "/read" || pathname === "/words") {
                e.preventDefault();
                const params = new URLSearchParams();
                if (keepView) params.set("view", view);
                params.set("q", q);
                window.history.pushState(null, "", `${action}?${params.toString()}`);
              }
            }}
          >
            <label htmlFor="search-mobile" className="visually-hidden">
              {label}
            </label>
            {keepView && <input type="hidden" name="view" value={view} />}
            <input
              ref={inputRef}
              key={`${action}:${currentQuery}`}
              id="search-mobile"
              name="q"
              type="search"
              placeholder={label}
              defaultValue={currentQuery}
            />
          </form>
          <button
            type="button"
            className="button small ghost"
            onClick={() => setOpen(false)}
          >
            Cancel
          </button>
        </div>
      )}
    </>
  );
}
