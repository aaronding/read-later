import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import zlib from "node:zlib";
import type { Readable } from "node:stream";
import type { StoredMessage } from "@/i18n/stored-message";
import { errorMessage } from "@/lib/error-message";
import { isBlockedAddress } from "./address-policy";

export type FetchErrorCode =
  | "bad_url"
  | "blocked_address"
  | "too_many_redirects"
  | "timeout"
  | "too_large"
  | "network";

/** A download that failed before we had a usable response. */
export class FetchError extends Error {
  constructor(
    readonly code: FetchErrorCode,
    /** What went wrong, as a message in the Errors namespace. */
    readonly storedMessage: StoredMessage,
    /** Worth trying again later (timeouts, network trouble). */
    readonly retryable: boolean,
  ) {
    super(storedMessage.key);
    this.name = "FetchError";
  }
}

export interface SafeFetchOptions {
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
  maxRedirects?: number;
  accept?: string;
  method?: "GET" | "POST";
  body?: string;
  contentType?: string;
  /** Tests replace DNS. */
  lookup?: typeof dns.lookup;
  /** Tests can allow a local server. Production always uses isBlockedAddress. */
  isAddressBlocked?: (address: string) => boolean;
}

export interface SafeFetchResponse {
  /** The URL after redirects. */
  url: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  contentType: string;
  body: Buffer;
  redirects: string[];
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError("bad_url", errorMessage("download.invalidUrl", { url: raw }), false);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new FetchError("bad_url", errorMessage("download.httpOnly"), false);
  }
  if (url.username || url.password) {
    throw new FetchError("bad_url", errorMessage("download.credentialsInUrl"), false);
  }
  return url;
}

/**
 * DNS lookup that refuses blocked addresses. It runs for the connection that
 * is actually made, so a hostname cannot pass the check and then resolve to a
 * private address (DNS rebinding).
 */
function guardedLookup(baseLookup: typeof dns.lookup, isBlocked: (address: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    baseLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "", 0);
      const list = addresses as dns.LookupAddress[];
      if (list.length === 0) {
        return callback(new FetchError("network", errorMessage("download.noAddress", { host: hostname }), true), "", 0);
      }
      const blocked = list.find((entry) => isBlocked(entry.address));
      if (blocked) {
        return callback(
          new FetchError("blocked_address", errorMessage("download.privateHost", { host: hostname }), false),
          "",
          0,
        );
      }
      if (options.all) {
        (callback as unknown as (err: null, addresses: dns.LookupAddress[]) => void)(null, list);
      } else {
        callback(null, list[0]!.address, list[0]!.family);
      }
    });
  };
}

function decodedStream(response: http.IncomingMessage): Readable {
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  switch (encoding) {
    case "gzip":
    case "x-gzip":
      return response.pipe(zlib.createGunzip());
    case "deflate":
      return response.pipe(zlib.createInflate());
    case "br":
      return response.pipe(zlib.createBrotliDecompress());
    default:
      return response;
  }
}

interface Hop {
  response: http.IncomingMessage;
  request: http.ClientRequest;
}

function requestOnce(url: URL, options: SafeFetchOptions, signal: AbortSignal): Promise<Hop> {
  const isBlocked = options.isAddressBlocked ?? isBlockedAddress;
  // IP literals skip DNS, so they are checked here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlocked(host)) {
    throw new FetchError("blocked_address", errorMessage("download.privateAddress", { host }), false);
  }
  const client = url.protocol === "https:" ? https : http;
  const method = options.method ?? "GET";
  const bodyBuf = options.body !== undefined ? Buffer.from(options.body, "utf8") : undefined;
  const headers: http.OutgoingHttpHeaders = {
    "user-agent": options.userAgent,
    accept: options.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
    "accept-encoding": "gzip, deflate, br",
  };
  if (bodyBuf !== undefined) {
    headers["content-type"] = options.contentType ?? "application/json";
    headers["content-length"] = String(bodyBuf.byteLength);
  }
  return new Promise((resolve, reject) => {
    const request = client.request(
      url,
      {
        method,
        headers,
        lookup: guardedLookup(options.lookup ?? dns.lookup, isBlocked),
        // Browsers and curl name the protocol they'll speak in the TLS
        // handshake (ALPN). Node leaves it out unless asked, and some sites'
        // bot protection refuses such handshakes: CNN answered Node's
        // HTTP/1.1 requests with a 403 and curl's with the page.
        ...(url.protocol === "https:" ? { ALPNProtocols: ["http/1.1"] } : {}),
        signal,
      },
      (response) => resolve({ response, request }),
    );
    request.on("error", (error) => {
      if (error instanceof FetchError) return reject(error);
      if (signal.aborted) return reject(signal.reason);
      reject(new FetchError("network", errorMessage("download.failed", { detail: error.message }), true));
    });
    if (bodyBuf !== undefined) request.end(bodyBuf);
    else request.end();
  });
}

function readBody(hop: Hop, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  const declared = Number(hop.response.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    hop.request.destroy();
    return Promise.reject(new FetchError("too_large", errorMessage("pageTooLarge"), false));
  }
  return new Promise((resolve, reject) => {
    const stream = decodedStream(hop.response);
    const chunks: Buffer[] = [];
    let total = 0;
    const fail = (error: Error) => {
      hop.request.destroy();
      stream.destroy();
      reject(error);
    };
    signal.addEventListener("abort", () => fail(signal.reason as Error), { once: true });
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      // Counted after decompression, so a small compressed bomb is stopped too.
      if (total > maxBytes) return fail(new FetchError("too_large", errorMessage("pageTooLarge"), false));
      chunks.push(chunk);
    });
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", (error) =>
      fail(
        error instanceof FetchError
          ? error
          : new FetchError("network", errorMessage("download.interrupted", { detail: error.message }), true),
      ),
    );
  });
}

/**
 * Downloads a page for extraction. http(s) only; private, loopback and
 * link-local addresses are refused on every hop, including after redirects;
 * the whole download has one time limit and a size limit.
 * Non-2xx responses are returned, not thrown, so the caller can tell a login
 * wall (401/403) from a missing page.
 */
export async function safeFetch(rawUrl: string, options: SafeFetchOptions): Promise<SafeFetchResponse> {
  const maxRedirects = options.maxRedirects ?? 5;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new FetchError("timeout", errorMessage("download.timeout"), true)),
    options.timeoutMs,
  );
  const redirects: string[] = [];
  try {
    let url = checkUrl(rawUrl);
    let hopOptions = options;
    for (;;) {
      const hop = await requestOnce(url, hopOptions, controller.signal);
      const status = hop.response.statusCode ?? 0;
      const location = hop.response.headers.location;
      if (REDIRECT_STATUSES.has(status) && location) {
        hop.response.resume();
        hop.request.destroy();
        if (redirects.length >= maxRedirects) {
          throw new FetchError("too_many_redirects", errorMessage("download.tooManyRedirects"), false);
        }
        url = checkUrl(new URL(location, url).href);
        redirects.push(url.href);
        if (status === 301 || status === 302 || status === 303) {
          hopOptions = { ...hopOptions, method: "GET", body: undefined, contentType: undefined };
        }
        continue;
      }
      const body = await readBody(hop, options.maxBytes, controller.signal);
      return {
        url: url.href,
        status,
        headers: hop.response.headers,
        contentType: String(hop.response.headers["content-type"] ?? ""),
        body,
        redirects,
      };
    }
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (controller.signal.aborted && controller.signal.reason instanceof FetchError) throw controller.signal.reason;
    throw new FetchError("network", errorMessage("download.failed", { detail: (error as Error).message }), true);
  } finally {
    clearTimeout(timer);
  }
}
