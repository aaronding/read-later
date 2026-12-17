"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { LibraryView } from "@/lib/library";

const VIEWS: LibraryView[] = ["inbox", "favorites", "archive"];

/** Compact magnifying-glass button in the mobile top bar that expands a search overlay. */
export function MobileSearchToggle() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentQuery = searchParams.get("q") ?? "";
  const [open, setOpen] = useState(Boolean(currentQuery));
  const inputRef = useRef<HTMLInputElement>(null);

  const inWords = pathname.startsWith("/words");
  const view = VIEWS.find((name) => pathname.startsWith(`/${name}`)) ?? "inbox";
  const action = inWords ? "/words" : `/${view}`;
  const label = inWords ? "Search Words" : "Search Read";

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
            onSubmit={() => {
              if (!inputRef.current?.value.trim()) setOpen(false);
            }}
          >
            <label htmlFor="search-mobile" className="visually-hidden">
              {label}
            </label>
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
