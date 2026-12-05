import type { AutoKeepLimit, HaveVersions, OfflineAction, OfflineSync } from "./copy";
import {
  clearOfflineActions,
  getAutoKeepLimit,
  getKept,
  keptVersions,
  listOfflineActions,
  pruneAutoKept,
  putCopies,
  removeKept,
  updateCopies,
} from "./store";

// Keeping an article on the device, replaying offline actions, and bringing
// kept + auto-kept copies up to date while online (decisions 153, 162).

const ENDPOINT = "/api/offline";

async function ask(payload: {
  have: HaveVersions;
  actions?: OfflineAction[];
  autoKeepLimit?: AutoKeepLimit;
}): Promise<OfflineSync> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  return (await response.json()) as OfflineSync;
}

/** Downloads an article's copy and pins it manually. Returns false when the server no longer has it. */
export async function keepArticle(id: string): Promise<boolean> {
  const { copies, removed } = await ask({ have: { [id]: (await getKept(id))?.version ?? null } });
  if (removed.includes(id)) {
    await removeKept([id]);
    return false;
  }
  await putCopies(copies, new Date(), { autoKept: false });
  await askToPersist();
  return true;
}

/**
 * Replays any queued offline actions, updates kept copies, pulls auto-kept
 * unread Inbox articles when enabled, and prunes stale auto-kept copies.
 * Does nothing when there are no kept articles, no pending actions and
 * auto-keep is off.
 */
export async function syncKept(): Promise<void> {
  const [have, actions, autoKeepLimit] = await Promise.all([
    keptVersions(),
    listOfflineActions(),
    getAutoKeepLimit(),
  ]);
  if (Object.keys(have).length === 0 && actions.length === 0 && autoKeepLimit === 0) return;

  const { copies, removed, appliedActions, autoKeepIds } = await ask({
    have,
    ...(actions.length > 0 ? { actions } : {}),
    ...(autoKeepLimit > 0 ? { autoKeepLimit } : {}),
  });

  if (appliedActions && appliedActions.length > 0) {
    await clearOfflineActions(appliedActions);
  }
  if (removed.length > 0) {
    await removeKept(removed);
  }

  const autoSet = new Set(autoKeepIds ?? []);
  const existingUpdates = copies.filter((copy) => Object.prototype.hasOwnProperty.call(have, copy.id));
  const newAutoCopies = copies.filter((copy) => !Object.prototype.hasOwnProperty.call(have, copy.id) && autoSet.has(copy.id));

  if (existingUpdates.length > 0) {
    await updateCopies(existingUpdates);
  }
  if (newAutoCopies.length > 0) {
    await putCopies(newAutoCopies, new Date(), { autoKept: true });
    await askToPersist();
  }
  if (autoKeepLimit === 0) {
    await pruneAutoKept(new Set());
  } else if (autoKeepIds !== undefined) {
    await pruneAutoKept(autoSet);
  }
}

/**
 * Asks the browser not to delete the kept articles when space runs low
 * (decision 156). Chrome decides by itself, Firefox asks the user, and
 * Safari keeps the storage of an app on the Home Screen.
 */
async function askToPersist(): Promise<void> {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // Keeping still worked; the browser only may delete it when space runs low.
  }
}
