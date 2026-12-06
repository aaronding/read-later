"use client";

import { useState } from "react";
import { faviconUrl, isEmailUrl } from "@/lib/favicon";
import { GlobeIcon, MailIcon } from "./icons";

/** Small site favicon beside an article's source name, falling back to an inline icon. */
export function SiteIcon({ url }: { url: string }) {
  const src = faviconUrl(url);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) {
    return (
      <span className="site-icon-fallback" aria-hidden="true">
        {isEmailUrl(url) ? <MailIcon size={14} /> : <GlobeIcon size={14} />}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="site-icon"
      src={src}
      alt=""
      aria-hidden="true"
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
    />
  );
}
