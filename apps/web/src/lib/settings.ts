import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { userAppearance, userSettings, type AiFeature, type AiModel } from "@/db/schema";
import { isGeminiModel, isSummaryModel, type SummaryModel } from "@/config/models";
import { toAppearance, type Appearance } from "./appearance";
import { isLocale, type AppLocale } from "@/i18n/locales";
import { getModelDefaults, listCatalogModels, listSelectableModels, type ModelDefaults } from "./model-catalog";

export interface Settings {
  defaultModel: SummaryModel;
  translationModel: SummaryModel;
  qaModel: SummaryModel;
  wordbookModel: SummaryModel;
  youtubeModel: SummaryModel;
  /** The interface language, or null to follow the browser. */
  locale: AppLocale | null;
}

export type SettingsPatch = {
  [K in keyof Settings]?: Settings[K] | null;
};

export interface SettingsView {
  selected: {
    defaultModel: string | null;
    translationModel: string | null;
    qaModel: string | null;
    wordbookModel: string | null;
    youtubeModel: string | null;
  };
  resolved: Settings;
  defaults: ModelDefaults;
  defaultLabels: Record<AiFeature, string>;
  selectableModels: AiModel[];
  selectableVideoModels: AiModel[];
  unavailableCategories: Array<{ feature: AiFeature; modelId: string }>;
}

function resolveWithCatalog(
  chosen: string | null | undefined,
  fallback: string,
  allowedIds: Set<string>,
  videoOnly = false,
): string {
  if (!chosen) return fallback;
  if (allowedIds.has(chosen)) return chosen;
  if (!videoOnly && isSummaryModel(chosen)) return fallback;
  if (videoOnly && isGeminiModel(chosen)) return fallback;
  return fallback;
}

export async function getSettings(db: Db, userId: string): Promise<Settings> {
  const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  const [defaults, catalog] = await Promise.all([getModelDefaults(db), listCatalogModels(db)]);

  const availableIds = new Set(catalog.filter((m) => m.available && (m.visibility === "public" || m.visibility === "admin")).map((m) => m.id));
  const availableVideoIds = new Set(
    catalog.filter((m) => m.available && m.supportsVideo && (m.visibility === "public" || m.visibility === "admin")).map((m) => m.id),
  );

  const defaultModel = resolveWithCatalog(row?.defaultModel, defaults.summary, availableIds) as SummaryModel;
  const translationFallback = row?.defaultModel && availableIds.has(row.defaultModel) ? defaultModel : defaults.translation;

  return {
    defaultModel,
    translationModel: resolveWithCatalog(row?.translationModel, translationFallback, availableIds) as SummaryModel,
    qaModel: resolveWithCatalog(row?.qaModel, defaults.qa, availableIds) as SummaryModel,
    wordbookModel: resolveWithCatalog(row?.wordbookModel, defaults.wordbook, availableIds) as SummaryModel,
    youtubeModel: resolveWithCatalog(row?.youtubeModel, defaults.youtube, availableVideoIds, true) as SummaryModel,
    locale: isLocale(row?.locale) ? row.locale : null,
  };
}

/**
 * Full view for the Settings page: raw saved choices (null = Default),
 * effective resolved models, current category defaults, selectable lists,
 * and any categories whose saved choice is no longer available.
 */
export async function getSettingsView(db: Db, userId: string, options: { isAdmin: boolean }): Promise<SettingsView> {
  const [[row], defaults, catalog, selectableModels, selectableVideoModels] = await Promise.all([
    db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1),
    getModelDefaults(db),
    listCatalogModels(db),
    listSelectableModels(db, { isAdmin: options.isAdmin }),
    listSelectableModels(db, { isAdmin: options.isAdmin, videoOnly: true }),
  ]);

  const byId = new Map(catalog.map((m) => [m.id, m]));
  const allowedIds = new Set(selectableModels.map((m) => m.id));
  const allowedVideoIds = new Set(selectableVideoModels.map((m) => m.id));

  const selected = {
    defaultModel: row?.defaultModel ?? null,
    translationModel: row?.translationModel ?? null,
    qaModel: row?.qaModel ?? null,
    wordbookModel: row?.wordbookModel ?? null,
    youtubeModel: row?.youtubeModel ?? null,
  };

  const unavailableCategories: Array<{ feature: AiFeature; modelId: string }> = [];
  if (selected.defaultModel && !allowedIds.has(selected.defaultModel)) {
    unavailableCategories.push({ feature: "summary", modelId: selected.defaultModel });
  }
  if (selected.translationModel && !allowedIds.has(selected.translationModel)) {
    unavailableCategories.push({ feature: "translation", modelId: selected.translationModel });
  }
  if (selected.qaModel && !allowedIds.has(selected.qaModel)) {
    unavailableCategories.push({ feature: "qa", modelId: selected.qaModel });
  }
  if (selected.wordbookModel && !allowedIds.has(selected.wordbookModel)) {
    unavailableCategories.push({ feature: "wordbook", modelId: selected.wordbookModel });
  }
  if (selected.youtubeModel && !allowedVideoIds.has(selected.youtubeModel)) {
    unavailableCategories.push({ feature: "youtube", modelId: selected.youtubeModel });
  }

  const labelFor = (id: string) => byId.get(id)?.label ?? id;
  const defaultModel = resolveWithCatalog(selected.defaultModel, defaults.summary, allowedIds) as SummaryModel;
  const translationFallback = selected.defaultModel && allowedIds.has(selected.defaultModel) ? defaultModel : defaults.translation;

  return {
    selected,
    resolved: {
      defaultModel,
      translationModel: resolveWithCatalog(selected.translationModel, translationFallback, allowedIds) as SummaryModel,
      qaModel: resolveWithCatalog(selected.qaModel, defaults.qa, allowedIds) as SummaryModel,
      wordbookModel: resolveWithCatalog(selected.wordbookModel, defaults.wordbook, allowedIds) as SummaryModel,
      youtubeModel: resolveWithCatalog(selected.youtubeModel, defaults.youtube, allowedVideoIds, true) as SummaryModel,
      locale: isLocale(row?.locale) ? row.locale : null,
    },
    defaults,
    defaultLabels: {
      summary: labelFor(defaults.summary),
      translation: labelFor(defaults.translation),
      qa: labelFor(defaults.qa),
      wordbook: labelFor(defaults.wordbook),
      youtube: labelFor(defaults.youtube),
    },
    selectableModels,
    selectableVideoModels,
    unavailableCategories,
  };
}

/**
 * Changes some settings and keeps the others. A setting never chosen stays
 * empty, so choosing a language doesn't fix the default model.
 */
export async function updateSettings(db: Db, userId: string, changes: SettingsPatch): Promise<void> {
  await db
    .insert(userSettings)
    .values({ userId, ...changes })
    .onConflictDoUpdate({ target: userSettings.userId, set: changes });
}

/** The user's appearance, or the default until they choose one. */
export async function getAppearance(db: Db, userId: string): Promise<Appearance> {
  const [row] = await db.select().from(userAppearance).where(eq(userAppearance.userId, userId)).limit(1);
  return toAppearance(
    row && {
      theme: row.theme,
      light: row.lightPalette,
      dark: row.darkPalette,
      font: row.font,
      summaryFont: row.summaryFont,
    },
  );
}

export async function saveAppearance(db: Db, userId: string, appearance: Appearance): Promise<void> {
  const values = {
    theme: appearance.theme,
    lightPalette: appearance.light,
    darkPalette: appearance.dark,
    font: appearance.font,
    summaryFont: appearance.summaryFont,
  };
  await db
    .insert(userAppearance)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: userAppearance.userId, set: values });
}
