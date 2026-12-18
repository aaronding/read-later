"use client";

import { useEffect, useRef, useState } from "react";

export type SortDirection = "asc" | "desc";

export interface SortOption<T extends string> {
  value: T;
  label: string;
}

function SortArrow({ dir, size = 14 }: { dir: SortDirection; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {dir === "asc" ? (
        <>
          <path d="M12 19V5" />
          <path d="m6 11 6-6 6 6" />
        </>
      ) : (
        <>
          <path d="M12 5v14" />
          <path d="m18 13-6 6-6-6" />
        </>
      )}
    </svg>
  );
}

export function SortMenu<T extends string>({
  value,
  dir,
  options,
  label = "Sort",
  onChange,
}: {
  value: T;
  dir: SortDirection;
  options: readonly SortOption<T>[];
  label?: string;
  onChange: (nextValue: T, nextDir: SortDirection) => void;
}) {
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const active = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (hostRef.current && !hostRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={hostRef} className="sort-menu">
      <button
        type="button"
        className="button small sort-menu-trigger"
        aria-label={`${label}: ${active?.label} (${dir === "asc" ? "ascending" : "descending"})`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg
          width={14}
          height={14}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 6h18" />
          <path d="M7 12h10" />
          <path d="M10 18h4" />
        </svg>
        <span>{active?.label}</span>
        <span className="sort-menu-dir" aria-hidden="true">
          <SortArrow dir={dir} size={13} />
        </span>
        <svg
          className="sort-menu-chevron"
          width={12}
          height={12}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <ul className="card sort-menu-list" role="menu" aria-label={label}>
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <li key={opt.value} role="none">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`sort-menu-item${selected ? " active" : ""}`}
                  onClick={() => {
                    const nextDir: SortDirection = selected
                      ? dir === "asc"
                        ? "desc"
                        : "asc"
                      : "asc";
                    onChange(opt.value, nextDir);
                    setOpen(false);
                  }}
                >
                  <span className="sort-menu-check" aria-hidden="true">
                    {selected && <SortArrow dir={dir} size={14} />}
                  </span>
                  <span className="sort-menu-label">{opt.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
