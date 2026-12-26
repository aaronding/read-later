"use server";

import { refresh } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { APP_NAME } from "@/config/app";
import { parseReleaseDate } from "@/config/models";
import { getDb } from "@/db";
import { LOCALE_COOKIE, isLocale, type AppLocale } from "@/i18n/locales";
import { PREFERENCE_COOKIE, THEME_COOKIE, isThemeMode } from "@/lib/visitor-preferences";
import { isAdmin, requireAdmin, requireUser } from "@/lib/auth";
import {
  checkProviderHealth,
  fetchVendorModels,
  isModelVisibility,
  listSelectableModels,
  replaceModelForAllUsers,
  setCategoryDefaults,
  updateModelMetadata,
  updateModelVisibility,
  type ProviderHealthResult,
} from "@/lib/model-catalog";
import { translateError } from "@/lib/error-message";
import { scheduleJobProcessing } from "@/lib/jobs/schedule";
import {
  deleteArticle,
  markOpened,
  retryArticle,
  setArchived,
  setFavorite,
  setRead,
  triageLater,
} from "@/lib/library";
import { toAppearance, type Appearance } from "@/lib/appearance";
import { SaveError, saveArticle, saveNotice } from "@/lib/save";
import { saveAppearance, updateSettings } from "@/lib/settings";
import { addTag, removeTag } from "@/lib/tags";
import { MAX_FEEDBACK_LENGTH, MAX_FEEDBACK_PER_DAY, sendFeedback } from "@/lib/feedback";
import { deleteFolder, findOrCreateFolder, setArticleFolder } from "@/lib/folders";
import { connectRedirect, extensionTokenName, parseConnectRequest } from "@/lib/extension-connect";
import { createApiToken, revokeApiToken } from "@/lib/tokens";
import { createOrRotateInboxAddress, disableInboxAddress } from "@/lib/inbox-address";
import { deleteTranslation, requestTranslation } from "@/lib/translations";
import { parseHttpUrl, parsePastedUrl } from "@/lib/urls";

// Every action checks the session itself and only touches the signed-in
// user's rows; the forms that call them are not a security boundary.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function articleId(formData: FormData): string {
  const id = String(formData.get("id") ?? "");
  if (!UUID.test(id)) throw new Error("Invalid article id.");
  return id;
}

function flag(formData: FormData, name: string): boolean {
  return formData.get(name) === "true";
}

/**
 * Refreshes the page the form is on, unless the reader is leaving it for its
 * list once the action is done (`leaving`, see LeavingForm): a refresh would
 * show the article archived, unread or not found for a moment first.
 */
function refreshUnlessLeaving(formData: FormData) {
  if (!flag(formData, "leaving")) refresh();
}

export async function archiveAction(formData: FormData) {
  const user = await requireUser();
  await setArchived(getDb(), user.id, articleId(formData), flag(formData, "archived"));
  refreshUnlessLeaving(formData);
}

export async function favoriteAction(formData: FormData) {
  const user = await requireUser();
  await setFavorite(getDb(), user.id, articleId(formData), flag(formData, "favorite"));
  refresh();
}

export async function readAction(formData: FormData) {
  const user = await requireUser();
  await setRead(getDb(), user.id, articleId(formData), flag(formData, "read"));
  refreshUnlessLeaving(formData);
}

export async function deleteAction(formData: FormData) {
  const user = await requireUser();
  await deleteArticle(getDb(), user.id, articleId(formData));
  refreshUnlessLeaving(formData);
}

export async function retryAction(formData: FormData) {
  const user = await requireUser();
  await retryArticle(getDb(), user.id, articleId(formData), { admin: isAdmin(user) });
  scheduleJobProcessing();
  refresh();
}

/** Translates a summary into another language, or tries a failed translation again. */
export async function translateSummaryAction(formData: FormData) {
  const user = await requireUser();
  const summaryId = String(formData.get("summaryId") ?? "");
  if (!UUID.test(summaryId)) throw new Error("Invalid summary id.");
  await requestTranslation(getDb(), { userId: user.id, summaryId, language: String(formData.get("language") ?? "") });
  scheduleJobProcessing();
  refresh();
}

export async function removeTranslationAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("translationId") ?? "");
  if (!UUID.test(id)) throw new Error("Invalid translation id.");
  await deleteTranslation(getDb(), user.id, id);
  refresh();
}

/** Called by the reader when it opens, rather than during render, so link prefetching can't mark articles read. */
export async function markOpenedAction(id: string) {
  const user = await requireUser();
  if (!UUID.test(id)) return;
  await markOpened(getDb(), user.id, id);
}

export async function triageAction(formData: FormData) {
  const user = await requireUser();
  const id = articleId(formData);
  const db = getDb();
  if (formData.get("decision") === "archive") await setArchived(db, user.id, id, true);
  else await triageLater(db, user.id, id);
  refresh();
}

/** The "Save it" button on the share confirmation page. */
export async function saveSharedLinkAction(formData: FormData) {
  const user = await requireUser();
  const url = parseHttpUrl(String(formData.get("url") ?? ""));
  if (!url) redirect("/read?shared=nolink");
  const result = await saveArticle(getDb(), {
    userId: user.id,
    url: url.href,
    title: String(formData.get("title") ?? "") || null,
    source: "android",
  });
  if (result.queued) scheduleJobProcessing();
  redirect(`/read?saved=${saveNotice(result)}`);
}

export interface SaveUrlState {
  ok: boolean;
  message: string;
}

export async function saveUrlAction(_previous: SaveUrlState, formData: FormData): Promise<SaveUrlState> {
  const user = await requireUser();
  const t = await getTranslations("Actions.saveUrl");
  const url = parsePastedUrl(String(formData.get("url") ?? ""));
  if (!url) return { ok: false, message: t("notAWebAddress") };
  try {
    const result = await saveArticle(getDb(), { userId: user.id, url: url.href, source: "web" });
    if (result.queued) scheduleJobProcessing();
    refresh();
    return {
      ok: true,
      message:
        saveNotice(result) === "refetching"
          ? t("alreadySavedRefetching")
          : result.outcome === "resaved"
            ? t("alreadySaved")
            : t("saved", { app: APP_NAME }),
    };
  } catch (error) {
    if (!(error instanceof SaveError)) throw error;
    return { ok: false, message: translateError(await getTranslations("Errors"), error.storedMessage) };
  }
}

export async function updateSettingsAction(formData: FormData) {
  const user = await requireUser();
  const db = getDb();
  const admin = isAdmin(user);
  const [selectable, selectableVideo] = await Promise.all([
    listSelectableModels(db, { isAdmin: admin }),
    listSelectableModels(db, { isAdmin: admin, videoOnly: true }),
  ]);
  const allowedIds = new Set(selectable.map((m) => m.id));
  const allowedVideoIds = new Set(selectableVideo.map((m) => m.id));

  const parseOptionalChoice = (
    key: string,
    videoOnly = false,
  ): { present: false } | { present: true; value: string | null } => {
    if (!formData.has(key)) return { present: false };
    const raw = formData.get(key);
    if (typeof raw !== "string") throw new Error("Unknown model.");
    if (raw === "default") return { present: true, value: null };
    const set = videoOnly ? allowedVideoIds : allowedIds;
    if (set.has(raw)) return { present: true, value: raw };
    throw new Error("Unknown model.");
  };

  const defaultModel = parseOptionalChoice("defaultModel");
  const translationModel = parseOptionalChoice("translationModel");
  const qaModel = parseOptionalChoice("qaModel");
  const wordbookModel = parseOptionalChoice("wordbookModel");
  const youtubeModel = parseOptionalChoice("youtubeModel", true);

  const patch = {
    ...(defaultModel.present ? { defaultModel: defaultModel.value } : {}),
    ...(translationModel.present ? { translationModel: translationModel.value } : {}),
    ...(qaModel.present ? { qaModel: qaModel.value } : {}),
    ...(wordbookModel.present ? { wordbookModel: wordbookModel.value } : {}),
    ...(youtubeModel.present ? { youtubeModel: youtubeModel.value } : {}),
  };

  if (Object.keys(patch).length === 0) throw new Error("Unknown model.");

  await updateSettings(db, user.id, patch);
  refresh();
}

export interface AdminModelActionResult {
  ok: boolean;
  message: string;
}

export async function fetchVendorModelsAction(): Promise<AdminModelActionResult> {
  const user = await requireAdmin();
  try {
    const result = await fetchVendorModels(getDb(), user.email);
    refresh();
    const parts = [
      `Synced ${result.syncedProviders.join(", ") || "no configured providers"}`,
      `${result.discovered.length} discovered`,
      ...(result.pricedUpdated.length > 0 ? [`${result.pricedUpdated.length} priced`] : []),
      `${result.markedUnavailable.length} unavailable`,
    ];
    if (result.errors.length > 0) {
      parts.push(`errors: ${result.errors.map((e) => `${e.provider} (${e.message})`).join(", ")}`);
    }
    return { ok: result.errors.length === 0, message: parts.join(" · ") };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Failed to fetch models." };
  }
}

export async function checkProvidersAction(): Promise<ProviderHealthResult[]> {
  await requireAdmin();
  return checkProviderHealth(getDb());
}

export async function updateModelVisibilityAction(modelId: string, visibility: string): Promise<AdminModelActionResult> {
  const user = await requireAdmin();
  if (!isModelVisibility(visibility)) return { ok: false, message: "Unknown visibility." };
  try {
    await updateModelVisibility(getDb(), modelId, visibility, user.email);
    refresh();
    return { ok: true, message: `Updated ${modelId} visibility to ${visibility}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Failed to update visibility." };
  }
}

export async function updateModelMetadataAction(
  modelId: string,
  patch: {
    label?: string;
    shortLabel?: string;
    supportsVideo?: boolean;
    serverFallback?: boolean;
    releasedAt?: string | null;
    inputPriceUsd?: number | null;
    outputPriceUsd?: number | null;
  },
): Promise<AdminModelActionResult> {
  const user = await requireAdmin();
  try {
    const { releasedAt, ...rest } = patch;
    const parsedReleasedAt =
      releasedAt === undefined
        ? undefined
        : releasedAt === null || releasedAt.trim() === ""
          ? null
          : parseReleaseDate(releasedAt);
    if (releasedAt !== undefined && releasedAt !== null && releasedAt.trim() !== "" && !parsedReleasedAt) {
      return { ok: false, message: "Invalid release date." };
    }
    await updateModelMetadata(getDb(), modelId, { ...rest, ...(releasedAt !== undefined ? { releasedAt: parsedReleasedAt } : {}) }, user.email);
    refresh();
    return { ok: true, message: `Saved metadata for ${modelId}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Failed to save metadata." };
  }
}

export async function saveModelDefaultsAction(next: {
  summary: string;
  translation: string;
  qa: string;
  wordbook: string;
  youtube: string;
}): Promise<AdminModelActionResult> {
  const user = await requireAdmin();
  try {
    await setCategoryDefaults(getDb(), next, user.id, user.email);
    refresh();
    return { ok: true, message: "Category defaults saved." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Failed to save defaults." };
  }
}

export async function replaceModelAction(params: {
  fromModelId: string;
  toModelId: string | null;
  updateQueuedJobs: boolean;
}): Promise<AdminModelActionResult> {
  const user = await requireAdmin();
  try {
    const result = await replaceModelForAllUsers(getDb(), {
      ...params,
      actorEmail: user.email,
    });
    refresh();
    const total = result.summary + result.translation + result.qa + result.wordbook + result.youtube;
    const target = params.toModelId ?? "Default";
    return {
      ok: true,
      message: `Replaced ${params.fromModelId} → ${target} (${total} selection(s)${result.queuedJobs ? `, ${result.queuedJobs} job(s)` : ""}).`,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Failed to replace model." };
  }
}

/**
 * Saves the appearance chosen in a picker. The picker has already changed the
 * page, so nothing is refreshed; the next page load reads the new choice.
 */
export async function saveAppearanceAction(choice: Appearance) {
  const user = await requireUser();
  await saveAppearance(getDb(), user.id, toAppearance(choice));
}

/**
 * Saves the interface language. A cookie remembers it on this browser too,
 * for pages seen signed out; "auto" follows the browser's languages again.
 */
export async function updateLocaleAction(formData: FormData) {
  const user = await requireUser();
  const value = formData.get("locale");
  const locale = isLocale(value) ? value : null;
  if (!locale && value !== "auto") throw new Error("Unknown language.");
  await updateSettings(getDb(), user.id, { locale });
  await rememberLocale(locale);
  refresh();
}

async function rememberLocale(locale: AppLocale | null) {
  const jar = await cookies();
  if (locale) jar.set(LOCALE_COOKIE, locale, PREFERENCE_COOKIE);
  else jar.delete(LOCALE_COOKIE);
}

/**
 * The language picker at the top of the site, for visitors who aren't signed
 * in. Until they choose, the language is the browser's, or English.
 */
export async function setVisitorLocaleAction(value: string) {
  if (!isLocale(value)) throw new Error("Unknown language.");
  await rememberLocale(value);
  refresh();
}

/** The theme picker at the top of the site, for visitors who aren't signed in. The page has already applied it. */
export async function setVisitorThemeAction(theme: string) {
  if (!isThemeMode(theme)) throw new Error("Unknown theme.");
  (await cookies()).set(THEME_COOKIE, theme, PREFERENCE_COOKIE);
}

export interface CreateTokenState {
  token?: string;
  name?: string;
  error?: string;
}

export async function createTokenAction(_previous: CreateTokenState, formData: FormData): Promise<CreateTokenState> {
  const user = await requireUser();
  const name = String(formData.get("name") ?? "").trim();
  if (!name) {
    const t = await getTranslations("Actions.createToken");
    return { error: t("nameRequired", { iphone: "iPhone" }) };
  }
  const { token, record } = await createApiToken(getDb(), user.id, name);
  refresh();
  // Returned once, to be shown once. Only the hash is stored.
  return { token, name: record.name };
}

/**
 * Approves the extension's Connect request: creates a token for this browser and
 * returns the address to send the window to, which hands it to the extension
 * (see extension-connect.ts), or null for a request that isn't the extension's.
 */
export async function connectExtensionAction(formData: FormData): Promise<string | null> {
  const user = await requireUser();
  const request = parseConnectRequest(formData.get("redirect_uri"), formData.get("state"));
  if (!request) return null;
  const { token } = await createApiToken(getDb(), user.id, await extensionTokenName());
  return connectRedirect(request, { token });
}

export async function revokeTokenAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("tokenId") ?? "");
  if (!UUID.test(id)) throw new Error("Invalid token id.");
  await revokeApiToken(getDb(), user.id, id);
  refresh();
}

export async function rotateInboxAddressAction() {
  const user = await requireUser();
  await createOrRotateInboxAddress(getDb(), user.id);
  refresh();
}

export async function disableInboxAddressAction() {
  const user = await requireUser();
  await disableInboxAddress(getDb(), user.id);
  refresh();
}

export interface FeedbackState {
  sent?: boolean;
  error?: string;
  // What was written, given back with an error: React empties the form after every action.
  message?: string;
}

export async function sendFeedbackAction(_previous: FeedbackState, formData: FormData): Promise<FeedbackState> {
  const user = await requireUser("/about");
  const message = String(formData.get("message") ?? "");
  const result = await sendFeedback(getDb(), user.id, message);
  if (result.ok) return { sent: true };
  const t = await getTranslations("About.feedback.errors");
  if (result.reason === "tooLong") return { error: t("tooLong", { max: MAX_FEEDBACK_LENGTH }), message };
  if (result.reason === "tooMany") return { error: t("tooMany", { count: MAX_FEEDBACK_PER_DAY }), message };
  return { error: t("empty"), message };
}

export async function addTagAction(formData: FormData) {
  const user = await requireUser();
  await addTag(getDb(), user.id, articleId(formData), String(formData.get("name") ?? ""));
  refresh();
}

export async function removeTagAction(formData: FormData) {
  const user = await requireUser();
  const tagId = String(formData.get("tagId") ?? "");
  if (!UUID.test(tagId)) throw new Error("Invalid tag id.");
  await removeTag(getDb(), user.id, articleId(formData), tagId);
  refresh();
}

export async function moveToFolderAction(formData: FormData) {
  const user = await requireUser();
  const db = getDb();
  const newName = String(formData.get("newFolder") ?? "").trim();
  const chosen = String(formData.get("folderId") ?? "");
  const folderId = newName ? await findOrCreateFolder(db, user.id, newName) : UUID.test(chosen) ? chosen : null;
  await setArticleFolder(db, user.id, articleId(formData), folderId);
  refresh();
}

export async function deleteFolderAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("folderId") ?? "");
  if (!UUID.test(id)) throw new Error("Invalid folder id.");
  await deleteFolder(getDb(), user.id, id);
  refresh();
}
