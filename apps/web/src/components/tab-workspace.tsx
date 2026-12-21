"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ReadClientView } from "./read-client-view";
import { WordbookView } from "./wordbook-view";

/**
 * Keeps /read and /words switching purely client-side (zero Next.js RSC
 * round-trips) with explicit SWR caching, while letting the initial SSR'd
 * page render `{children}` directly so SSR and hydration match 100%.
 */
export function TabWorkspace({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [initialPathname] = useState(pathname);
  const [switched, setSwitched] = useState(false);

  useEffect(() => {
    if (pathname !== initialPathname) {
      setSwitched(true);
    }
  }, [pathname, initialPathname]);

  if (switched) {
    if (pathname === "/read") {
      return (
        <div key="read" className="animate-content">
          <ReadClientView />
        </div>
      );
    }
    if (pathname === "/words") {
      return (
        <div key="words" className="animate-content">
          <WordbookView />
        </div>
      );
    }
  }
  return <>{children}</>;
}
