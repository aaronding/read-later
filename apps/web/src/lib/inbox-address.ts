import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import { inboxAddresses, users, type InboxAddress } from "@/db/schema";

/** Domain configured for per-user newsletter inbox addresses (e.g. `in.readsooner.com`), or null when disabled. */
export function emailInboxDomain(): string | null {
  const domain = process.env.EMAIL_INBOX_DOMAIN?.trim().toLowerCase().replace(/^@/, "");
  return domain || null;
}

export function formatInboxAddress(localPart: string, domain = emailInboxDomain()): string | null {
  if (!domain) return null;
  return `${localPart}@${domain}`;
}

/**
 * Pulls the normalized local part from a recipient header (`Name <abc+tag@in.readsooner.com>`
 * or `abc@in.readsooner.com`), dropping any `+subaddress` tag.
 */
export function extractInboxLocalPart(recipient: string): string | null {
  const angle = /<([^>]+)>/.exec(recipient)?.[1] ?? recipient;
  const trimmed = angle.trim().toLowerCase();
  const at = trimmed.indexOf("@");
  if (at <= 0) return null;
  const rawLocal = trimmed.slice(0, at);
  const local = rawLocal.split("+")[0] ?? "";
  return /^[a-z0-9._-]{8,64}$/.test(local) ? local : null;
}

export async function getActiveInboxAddress(db: Db, userId: string): Promise<InboxAddress | null> {
  const [row] = await db
    .select()
    .from(inboxAddresses)
    .where(and(eq(inboxAddresses.userId, userId), isNull(inboxAddresses.revokedAt)))
    .orderBy(desc(inboxAddresses.createdAt))
    .limit(1);
  return row ?? null;
}

/** Revokes any active newsletter address for this user and creates a fresh secret local part. */
export async function createOrRotateInboxAddress(db: Db, userId: string): Promise<InboxAddress> {
  const localPart = randomBytes(10).toString("hex");
  return db.transaction(async (tx) => {
    await tx
      .update(inboxAddresses)
      .set({ revokedAt: new Date() })
      .where(and(eq(inboxAddresses.userId, userId), isNull(inboxAddresses.revokedAt)));
    const [created] = await tx
      .insert(inboxAddresses)
      .values({ userId, localPart })
      .returning();
    return created!;
  });
}

export async function disableInboxAddress(db: Db, userId: string): Promise<void> {
  await db
    .update(inboxAddresses)
    .set({ revokedAt: new Date() })
    .where(and(eq(inboxAddresses.userId, userId), isNull(inboxAddresses.revokedAt)));
}

/** Resolves an active newsletter address to its owner, or null when unknown or revoked. */
export async function findInboxOwner(db: Db, recipient: string): Promise<{ userId: string; email: string } | null> {
  const localPart = extractInboxLocalPart(recipient);
  if (!localPart) return null;
  const [row] = await db
    .select({ userId: inboxAddresses.userId, email: users.email })
    .from(inboxAddresses)
    .innerJoin(users, eq(users.id, inboxAddresses.userId))
    .where(and(eq(inboxAddresses.localPart, localPart), isNull(inboxAddresses.revokedAt)))
    .limit(1);
  return row ?? null;
}
