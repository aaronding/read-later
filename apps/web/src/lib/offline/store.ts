import type { AutoKeepLimit, KeptArticle, OfflineAction, OfflineActionKind, OfflineCopy } from "./copy";
import { isAutoKeepLimit } from "./copy";

// The articles kept on this device, in the browser's IndexedDB (decision 153).
// One database for the site: the kept articles, pending offline actions, and
// the account + auto-keep preference they belong to (decisions 154, 162).
// Every change is announced to this tab's listeners and, through a
// BroadcastChannel, to the site's other tabs.

const DB_NAME = "readsooner-offline";
const DB_VERSION = 2;
const ARTICLES = "articles";
const META = "meta";
const ACTIONS = "actions";
const OWNER_KEY = "owner";
const AUTO_KEEP_KEY = "autoKeepLimit";
const CHANNEL = "readsooner-offline";

/** The account the kept articles belong to. */
export interface KeptOwner {
  id: string;
  email: string;
}

let opening: Promise<IDBDatabase> | null = null;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** True where this browser can keep articles. */
export function canKeep(): boolean {
  return typeof indexedDB !== "undefined";
}

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ARTICLES)) db.createObjectStore(ARTICLES, { keyPath: "id" });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      if (!db.objectStoreNames.contains(ACTIONS)) db.createObjectStore(ACTIONS, { keyPath: "id" });
    };
    req.onsuccess = () => {
      const db = req.result;
      // A newer version of the app in another tab wants to upgrade it.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

/** Closes the connection, so the next call opens it again (for tests). */
export async function closeStore(): Promise<void> {
  const current = opening;
  opening = null;
  if (current) (await current.catch(() => null))?.close();
}

const listeners = new Set<() => void>();
let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
    if (channel) channel.onmessage = () => listeners.forEach((listener) => listener());
  }
  return channel;
}

function changed() {
  listeners.forEach((listener) => listener());
  getChannel()?.postMessage("changed");
}

/** Calls `listener` whenever the kept articles, actions or settings change, in this tab or another. */
export function subscribe(listener: () => void): () => void {
  getChannel();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every kept article, the most recently kept first. */
export async function listKept(): Promise<KeptArticle[]> {
  const db = await open();
  const rows = await request(db.transaction(ARTICLES).objectStore(ARTICLES).getAll() as IDBRequest<KeptArticle[]>);
  return rows.sort((a, b) => b.keptAt.localeCompare(a.keptAt));
}

/** The ids of the kept articles, without reading their text. */
export async function keptIdList(): Promise<string[]> {
  const db = await open();
  return request(db.transaction(ARTICLES).objectStore(ARTICLES).getAllKeys() as IDBRequest<string[]>);
}

export async function getKept(id: string): Promise<KeptArticle | undefined> {
  const db = await open();
  return request(db.transaction(ARTICLES).objectStore(ARTICLES).get(id) as IDBRequest<KeptArticle | undefined>);
}

/** Each kept article's id and the version of its copy. */
export async function keptVersions(): Promise<Record<string, string>> {
  return Object.fromEntries((await listKept()).map((article) => [article.id, article.version]));
}

/**
 * Keeps these copies, replacing older ones of the same articles. An article
 * kept before keeps the time it was first kept, so it stays in its place.
 * Manual keeps (`autoKept: false`) promote an auto-kept article to pinned;
 * auto-keeps (`autoKept: true`) never downgrade an already-pinned article.
 */
export async function putCopies(
  copies: OfflineCopy[],
  now = new Date(),
  options: { autoKept?: boolean } = {},
): Promise<void> {
  if (copies.length === 0) return;
  const db = await open();
  const transaction = db.transaction(ARTICLES, "readwrite");
  const store = transaction.objectStore(ARTICLES);
  for (const copy of copies) {
    const existing = store.get(copy.id) as IDBRequest<KeptArticle | undefined>;
    existing.onsuccess = () => {
      const prev = existing.result;
      const autoKept =
        options.autoKept === undefined
          ? prev?.autoKept
          : options.autoKept
            ? prev
              ? Boolean(prev.autoKept)
              : true
            : false;
      store.put({
        ...copy,
        keptAt: prev?.keptAt ?? now.toISOString(),
        ...(autoKept !== undefined ? { autoKept } : {}),
      } satisfies KeptArticle);
    };
  }
  await done(transaction);
  changed();
}

/** Updates copies only of articles still kept, so one removed while a sync ran stays removed. */
export async function updateCopies(copies: OfflineCopy[]): Promise<void> {
  if (copies.length === 0) return;
  const db = await open();
  const transaction = db.transaction(ARTICLES, "readwrite");
  const store = transaction.objectStore(ARTICLES);
  for (const copy of copies) {
    const existing = store.get(copy.id) as IDBRequest<KeptArticle | undefined>;
    existing.onsuccess = () => {
      const prev = existing.result;
      if (prev) {
        store.put({
          ...copy,
          keptAt: prev.keptAt,
          ...(prev.autoKept !== undefined ? { autoKept: prev.autoKept } : {}),
        } satisfies KeptArticle);
      }
    };
  }
  await done(transaction);
  changed();
}

export async function removeKept(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await open();
  const transaction = db.transaction(ARTICLES, "readwrite");
  for (const id of ids) transaction.objectStore(ARTICLES).delete(id);
  await done(transaction);
  changed();
}

/** Removes auto-kept articles that are no longer in `keepIds`, leaving manually-pinned ones untouched. */
export async function pruneAutoKept(keepIds: ReadonlySet<string>): Promise<void> {
  const kept = await listKept();
  const stale = kept.filter((article) => article.autoKept && !keepIds.has(article.id)).map((article) => article.id);
  if (stale.length > 0) await removeKept(stale);
}

/** Removes every kept article, queued action, auto-keep preference and owner, as signing out does. */
export async function clearKept(): Promise<void> {
  const db = await open();
  const transaction = db.transaction([ARTICLES, META, ACTIONS], "readwrite");
  transaction.objectStore(ARTICLES).clear();
  transaction.objectStore(ACTIONS).clear();
  transaction.objectStore(META).delete(OWNER_KEY);
  transaction.objectStore(META).delete(AUTO_KEEP_KEY);
  await done(transaction);
  changed();
}

/** The account the kept articles belong to, if any. */
export async function getOwner(): Promise<KeptOwner | undefined> {
  const db = await open();
  return request(db.transaction(META).objectStore(META).get(OWNER_KEY) as IDBRequest<KeptOwner | undefined>);
}

/**
 * Records the signed-in account as the one the kept articles belong to.
 * Articles and queued actions from another account are removed first, so no
 * account sees or replays another's. Returns true when it removed some.
 */
export async function claimOwner(owner: KeptOwner): Promise<boolean> {
  const db = await open();
  const transaction = db.transaction([ARTICLES, META, ACTIONS], "readwrite");
  const meta = transaction.objectStore(META);
  let cleared = false;
  const current = meta.get(OWNER_KEY) as IDBRequest<KeptOwner | undefined>;
  current.onsuccess = () => {
    if (current.result && current.result.id !== owner.id) {
      transaction.objectStore(ARTICLES).clear();
      transaction.objectStore(ACTIONS).clear();
      meta.delete(AUTO_KEEP_KEY);
      cleared = true;
    }
    if (current.result?.id !== owner.id || current.result.email !== owner.email) {
      meta.put({ id: owner.id, email: owner.email } satisfies KeptOwner, OWNER_KEY);
    }
  };
  await done(transaction);
  if (cleared) changed();
  return cleared;
}

/** How many newest unread Inbox articles this device keeps automatically (0 = off). */
export async function getAutoKeepLimit(): Promise<AutoKeepLimit> {
  const db = await open();
  const value = await request(db.transaction(META).objectStore(META).get(AUTO_KEEP_KEY) as IDBRequest<unknown>);
  return isAutoKeepLimit(value) ? value : 0;
}

export async function setAutoKeepLimit(limit: AutoKeepLimit): Promise<void> {
  const db = await open();
  const transaction = db.transaction(META, "readwrite");
  transaction.objectStore(META).put(limit, AUTO_KEEP_KEY);
  await done(transaction);
  changed();
}

/** Queued offline actions, oldest first so the server replays them in order. */
export async function listOfflineActions(): Promise<OfflineAction[]> {
  const db = await open();
  const rows = await request(db.transaction(ACTIONS).objectStore(ACTIONS).getAll() as IDBRequest<OfflineAction[]>);
  return rows.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
}

function actionGroup(kind: OfflineActionKind): "archive" | "favorite" | "delete" {
  if (kind === "archive" || kind === "unarchive") return "archive";
  if (kind === "favorite" || kind === "unfavorite") return "favorite";
  return "delete";
}

function newActionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Queues an offline Archive, Favorite or Delete action and applies it
 * optimistically to the local kept copy. Earlier superseded actions for the
 * same article are collapsed so only the final intent is sent on reconnect.
 */
export async function queueOfflineAction(
  articleId: string,
  action: OfflineActionKind,
  now = new Date(),
): Promise<OfflineAction> {
  const entry: OfflineAction = {
    id: newActionId(),
    articleId,
    action,
    queuedAt: now.toISOString(),
  };
  const group = actionGroup(action);
  const db = await open();
  const transaction = db.transaction([ARTICLES, ACTIONS], "readwrite");
  const articlesStore = transaction.objectStore(ARTICLES);
  const actionsStore = transaction.objectStore(ACTIONS);

  const existingActions = actionsStore.getAll() as IDBRequest<OfflineAction[]>;
  existingActions.onsuccess = () => {
    for (const prev of existingActions.result) {
      if (prev.articleId !== articleId) continue;
      if (group === "delete" || actionGroup(prev.action) === group) {
        actionsStore.delete(prev.id);
      }
    }
    actionsStore.put(entry);
  };

  if (action === "delete") {
    articlesStore.delete(articleId);
  } else {
    const existingArticle = articlesStore.get(articleId) as IDBRequest<KeptArticle | undefined>;
    existingArticle.onsuccess = () => {
      const prev = existingArticle.result;
      if (!prev) return;
      const updated: KeptArticle = { ...prev };
      if (action === "archive") updated.archived = true;
      if (action === "unarchive") updated.archived = false;
      if (action === "favorite") updated.favorite = true;
      if (action === "unfavorite") updated.favorite = false;
      articlesStore.put(updated);
    };
  }

  await done(transaction);
  changed();
  return entry;
}

/** Removes queued actions that the server has applied. */
export async function clearOfflineActions(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await open();
  const transaction = db.transaction(ACTIONS, "readwrite");
  for (const id of ids) transaction.objectStore(ACTIONS).delete(id);
  await done(transaction);
  changed();
}

/** About how many bytes the kept articles take, counting their text as UTF-16, as browsers store it. */
export function keptBytes(articles: KeptArticle[]): number {
  return articles.reduce((total, article) => total + JSON.stringify(article).length * 2, 0);
}
