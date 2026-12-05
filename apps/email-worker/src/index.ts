import PostalMime from "postal-mime";

export interface Env {
  APP_URL: string;
  EMAIL_INGEST_SECRET: string;
}

const MAX_RAW_BYTES = 4 * 1024 * 1024;

export interface EmailMessageLike {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize?: number;
  setReject(reason: string): void;
}

async function readStreamWithLimit(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Parses an inbound MIME email and forwards it to the web app's /api/save/email endpoint. */
export async function ingestEmail(
  message: EmailMessageLike,
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; body: string }> {
  if (!env.APP_URL || !env.EMAIL_INGEST_SECRET) {
    throw new Error("Set APP_URL (a var) and EMAIL_INGEST_SECRET (a secret) first.");
  }
  if (message.rawSize !== undefined && message.rawSize > MAX_RAW_BYTES) {
    message.setReject("Message exceeds 4 MB limit.");
    return { status: 413, body: "too_large" };
  }
  const raw = await readStreamWithLimit(message.raw, MAX_RAW_BYTES);
  if (!raw) {
    message.setReject("Message exceeds 4 MB limit.");
    return { status: 413, body: "too_large" };
  }

  const parsed = await PostalMime.parse(raw);
  const payload = {
    to: message.to,
    from: parsed.from?.address || message.from,
    fromName: parsed.from?.name || null,
    subject: parsed.subject || null,
    html: parsed.html || null,
    text: parsed.text || null,
    date: parsed.date || null,
    messageId: parsed.messageId || null,
  };

  const response = await fetchImpl(`${env.APP_URL.replace(/\/+$/, "")}/api/save/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.EMAIL_INGEST_SECRET}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await response.text();
  if (response.status === 404 || response.status === 403) {
    message.setReject("Unknown or disabled inbox address.");
  } else if (!response.ok) {
    throw new Error(`/api/save/email answered ${response.status}: ${body.slice(0, 300)}`);
  }
  return { status: response.status, body };
}

export default {
  async email(message: ForwardableEmailMessage, env: Env) {
    const result = await ingestEmail(message, env);
    console.log(`save/email (${result.status}): ${result.body.slice(0, 200)}`);
  },
} satisfies ExportedHandler<Env>;
