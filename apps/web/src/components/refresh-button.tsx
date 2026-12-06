"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { RefreshIcon } from "./icons";

/** Reloads the current list of articles from the server without a full page reload. */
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
      className={`button small ghost refresh-button${busy ? " refreshing" : ""}`}
      onClick={refresh}
      disabled={isPending}
      aria-busy={isPending}
    >
      <RefreshIcon size={15} />
      <span>{t("refresh")}</span>
    </button>
  );
}
