/** True for email-only newsletter saves that have no web URL. */
export function isEmailUrl(url: string): boolean {
  return /^(?:mailto|email):/i.test(url);
}

/** Public hostname for fetching a site's favicon, or null for non-web / local addresses. */
export function faviconHost(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || !host.includes(".")) return null;
  if (host.includes(":")) return null; // IPv6
  if (/^\d+(?:\.\d+){3}$/.test(host)) return null; // IPv4
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null;
  return host;
}

/** Favicon URL for an article's site, or null when a fallback icon should be shown instead. */
export function faviconUrl(url: string): string | null {
  const host = faviconHost(url);
  return host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32` : null;
}

/** Readable hostname fallback when an article has no site name or title. */
export function displayHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}
