"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { RefreshIcon } from "./icons";

/** Shared top-bar icon button that reloads the current page from the server. */
export function RefreshButton() {
  const t = useTranslations("Common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [spinning, setSpinning] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  function refresh() {
    setSpinning(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSpinning(false), 450);
    startTransition(() => {
      router.refresh();
    });
  }

  const busy = isPending || spinning;
  return (
    <button
      type="button"
      className={`button topbar-refresh-button refresh-button${busy ? " refreshing" : ""}`}
      onClick={refresh}
      disabled={isPending}
      aria-busy={isPending}
      aria-label={t("refresh")}
      title={t("refresh")}
    >
      <RefreshIcon size={18} />
    </button>
  );
}
