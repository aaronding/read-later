import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import {
  aiModelDefaults,
  aiModelHistory,
  aiModels,
  jobs,
  userSettings,
  type AiFeature,
  type AiModel,
  type AiModelHistoryRow,
  type ModelHistoryEventType,
  type ModelVisibility,
} from "@/db/schema";
import {
  anyProviderConfigured,
  defaultServerFallback,
  initialDefaultModel,
  isProviderConfigured,
  modelProvider,
  parseReleaseDate,
  qaModel as defaultQaModel,
  type ModelPrice,
  type ModelProvider,
} from "@/config/models";
import { fetchLiveVendorMetadata, resolveVendorPrice, resolveVendorReleaseDate } from "./model-pricing";
import { sortCatalogModels } from "./model-sort";

export const AI_FEATURES: readonly AiFeature[] = ["summary", "translation", "qa", "wordbook", "youtube"] as const;
export const MODEL_VISIBILITIES: readonly ModelVisibility[] = ["discovered", "admin", "public", "retired"] as const;

export type ModelDefaults = Record<AiFeature, string>;

export interface CatalogModelRuntime {
  id: string;
  provider: ModelProvider;
  label: string;
  serverFallback: boolean;
  price: ModelPrice | null;
}

export interface FeatureSelectionCounts {
  summary: number;
  translation: number;
  qa: number;
  wordbook: number;
  youtube: number;
  totalUsers: number;
}

export interface VendorFetchResult {
  discovered: string[];
  pricedUpdated: string[];
  markedUnavailable: string[];
  errors: Array<{ provider: ModelProvider; message: string }>;
  syncedProviders: ModelProvider[];
}

const EMPTY_COUNTS: FeatureSelectionCounts = {
  summary: 0,
  translation: 0,
  qa: 0,
  wordbook: 0,
  youtube: 0,
  totalUsers: 0,
};

export function isModelVisibility(value: unknown): value is ModelVisibility {
  return typeof value === "string" && (MODEL_VISIBILITIES as readonly string[]).includes(value);
}

export function isAiFeature(value: unknown): value is AiFeature {
  return typeof value === "string" && (AI_FEATURES as readonly string[]).includes(value);
}

/** Env-based fallback defaults used only when a row is missing from `ai_model_defaults`. */
function fallbackDefaults(): ModelDefaults {
  const summary = initialDefaultModel();
  const qa = defaultQaModel();
  return {
    summary,
    translation: summary,
    qa,
    wordbook: qa,
    youtube: "gemini-4-hydrogen",
  };
}

/** Records one lifecycle event in `ai_model_history`. */
async function logHistory(
  db: Db,
  event: {
    eventType: ModelHistoryEventType;
    modelId?: string | null;
    summary: string;
    details?: Record<string, unknown>;
    actorEmail?: string | null;
  },
): Promise<void> {
  await db.insert(aiModelHistory).values({
    eventType: event.eventType,
    modelId: event.modelId ?? null,
    summary: event.summary,
    details: event.details ?? null,
    actorEmail: event.actorEmail ?? null,
  });
}

/** All models in the catalog, sorted by release date desc, then price asc by default. */
export async function listCatalogModels(db: Db): Promise<AiModel[]> {
  const rows = await db.select().from(aiModels);
  return sortCatalogModels(rows, "release_desc_price_asc");
}

/**
 * Models selectable by a user. Admins see `public` + `admin`; regular users
 * see only `public`. Gated by configured provider API keys when any key is set.
 */
export async function listSelectableModels(
  db: Db,
  options: { isAdmin: boolean; videoOnly?: boolean },
): Promise<AiModel[]> {
  const allowed: ModelVisibility[] = options.isAdmin ? ["public", "admin"] : ["public"];
  const rows = await listCatalogModels(db);
  const gateByKeys = anyProviderConfigured();
  return rows.filter((m) => {
    if (!m.available) return false;
    if (!allowed.includes(m.visibility)) return false;
    if (options.videoOnly && !m.supportsVideo) return false;
    if (gateByKeys && (m.provider === "anthropic" || m.provider === "google")) {
      return isProviderConfigured(m.provider);
    }
    return true;
  });
}

/** The 5 category defaults stored in `ai_model_defaults`. */
export async function getModelDefaults(db: Db): Promise<ModelDefaults> {
  const rows = await db.select().from(aiModelDefaults);
  const result = fallbackDefaults();
  for (const row of rows) {
    if (isAiFeature(row.feature)) {
      result[row.feature] = row.modelId;
    }
  }
  return result;
}

/** Which category defaults currently point to each model ID. */
export async function getDefaultFeaturesByModel(db: Db): Promise<Record<string, AiFeature[]>> {
  const defaults = await getModelDefaults(db);
  const map: Record<string, AiFeature[]> = {};
  for (const feature of AI_FEATURES) {
    const modelId = defaults[feature];
    map[modelId] = [...(map[modelId] ?? []), feature];
  }
  return map;
}

/**
 * Counts how many users explicitly selected each model across the 5 columns of
 * `user_settings`. Null values mean "Default" and are not counted here.
 */
export async function getUserSelectionCounts(db: Db): Promise<Record<string, FeatureSelectionCounts>> {
  const rows = await db.select().from(userSettings);
  const counts: Record<string, FeatureSelectionCounts> = {};
  const userSets = new Map<string, Set<string>>();

  const record = (modelId: string | null, feature: AiFeature, userId: string) => {
    if (!modelId) return;
    counts[modelId] ??= { ...EMPTY_COUNTS };
    counts[modelId][feature] += 1;
    let set = userSets.get(modelId);
    if (!set) {
      set = new Set<string>();
      userSets.set(modelId, set);
    }
    set.add(userId);
  };

  for (const row of rows) {
    record(row.defaultModel, "summary", row.userId);
    record(row.translationModel, "translation", row.userId);
    record(row.qaModel, "qa", row.userId);
    record(row.wordbookModel, "wordbook", row.userId);
    record(row.youtubeModel, "youtube", row.userId);
  }

  for (const [modelId, set] of userSets) {
    counts[modelId]!.totalUsers = set.size;
  }
  return counts;
}

/** Recent catalog history events, newest first. */
export async function getModelHistory(db: Db, limit = 100): Promise<AiModelHistoryRow[]> {
  return db.select().from(aiModelHistory).orderBy(desc(aiModelHistory.createdAt)).limit(limit);
}

/** Updates a model's visibility tier while protecting active category defaults. */
export async function updateModelVisibility(
  db: Db,
  modelId: string,
  visibility: ModelVisibility,
  actorEmail: string | null,
): Promise<void> {
  const [existing] = await db.select().from(aiModels).where(eq(aiModels.id, modelId)).limit(1);
  if (!existing) throw new Error(`Unknown model: ${modelId}`);
  if (existing.visibility === visibility) return;

  if (visibility !== "public") {
    const defaultsByModel = await getDefaultFeaturesByModel(db);
    const assigned = defaultsByModel[modelId] ?? [];
    if (assigned.length > 0) {
      throw new Error(`Cannot change "${existing.label}" to "${visibility}" while it is the default for: ${assigned.join(", ")}.`);
    }
  }

  await db
    .update(aiModels)
    .set({
      visibility,
      retiredAt: visibility === "retired" ? new Date() : null,
    })
    .where(eq(aiModels.id, modelId));

  await logHistory(db, {
    eventType: "visibility",
    modelId,
    summary: `Moved ${modelId} from ${existing.visibility} to ${visibility}.`,
    details: { from: existing.visibility, to: visibility },
    actorEmail,
  });
}

export interface ModelMetadataPatch {
  label?: string;
  shortLabel?: string;
  supportsVideo?: boolean;
  serverFallback?: boolean;
  releasedAt?: Date | null;
  inputPriceUsd?: number | null;
  outputPriceUsd?: number | null;
  longPromptOverTokens?: number | null;
  longPromptInputPriceUsd?: number | null;
  longPromptOutputPriceUsd?: number | null;
}

/** Edits a model's display label, release date, pricing, and capability flags. */
export async function updateModelMetadata(
  db: Db,
  modelId: string,
  patch: ModelMetadataPatch,
  actorEmail: string | null,
): Promise<void> {
  const [existing] = await db.select().from(aiModels).where(eq(aiModels.id, modelId)).limit(1);
  if (!existing) throw new Error(`Unknown model: ${modelId}`);

  if (patch.supportsVideo === false) {
    const defaults = await getModelDefaults(db);
    if (defaults.youtube === modelId) {
      throw new Error(`Cannot remove video support from "${existing.label}" while it is the YouTube default.`);
    }
  }

  const update: Partial<typeof aiModels.$inferInsert> = {};
  if (patch.label !== undefined && patch.label.trim()) update.label = patch.label.trim();
  if (patch.shortLabel !== undefined && patch.shortLabel.trim()) update.shortLabel = patch.shortLabel.trim();
  if (patch.supportsVideo !== undefined) update.supportsVideo = patch.supportsVideo;
  if (patch.serverFallback !== undefined) update.serverFallback = patch.serverFallback;
  if (patch.releasedAt !== undefined) update.releasedAt = patch.releasedAt;
  if (patch.inputPriceUsd !== undefined) update.inputPriceUsd = patch.inputPriceUsd;
  if (patch.outputPriceUsd !== undefined) update.outputPriceUsd = patch.outputPriceUsd;
  if (patch.longPromptOverTokens !== undefined) update.longPromptOverTokens = patch.longPromptOverTokens;
  if (patch.longPromptInputPriceUsd !== undefined) update.longPromptInputPriceUsd = patch.longPromptInputPriceUsd;
  if (patch.longPromptOutputPriceUsd !== undefined) update.longPromptOutputPriceUsd = patch.longPromptOutputPriceUsd;

  if (Object.keys(update).length === 0) return;

  await db.update(aiModels).set(update).where(eq(aiModels.id, modelId));

  const nextIn = update.inputPriceUsd !== undefined ? update.inputPriceUsd : existing.inputPriceUsd;
  const nextOut = update.outputPriceUsd !== undefined ? update.outputPriceUsd : existing.outputPriceUsd;
  const priceText = nextIn != null && nextOut != null ? `$${nextIn} / $${nextOut} per 1M` : "unpriced";

  await logHistory(db, {
    eventType: "pricing",
    modelId,
    summary: `Updated ${modelId} (${priceText}).`,
    details: update,
    actorEmail,
  });
}

/** Updates one or more category defaults. Defaults must be public & available (and video-capable for YouTube). */
export async function setCategoryDefaults(
  db: Db,
  next: Partial<ModelDefaults>,
  actorUserId: string | null,
  actorEmail: string | null,
): Promise<void> {
  const current = await getModelDefaults(db);
  const catalog = await db.select().from(aiModels);
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const changes: string[] = [];

  for (const feature of AI_FEATURES) {
    const modelId = next[feature];
    if (!modelId) continue;
    const model = byId.get(modelId);
    if (!model) throw new Error(`Unknown model: ${modelId}`);
    if (model.visibility !== "public" || !model.available) {
      throw new Error(`Default for "${feature}" must be a public, available model.`);
    }
    if (feature === "youtube" && !model.supportsVideo) {
      throw new Error(`Default for "youtube" must support video.`);
    }
    if (current[feature] !== modelId) {
      await db
        .insert(aiModelDefaults)
        .values({ feature, modelId, updatedBy: actorUserId })
        .onConflictDoUpdate({
          target: aiModelDefaults.feature,
          set: { modelId, updatedBy: actorUserId, updatedAt: new Date() },
        });
      changes.push(`${feature}: ${current[feature]} → ${modelId}`);
    }
  }

  if (changes.length > 0) {
    await logHistory(db, {
      eventType: "default",
      summary: `Updated defaults: ${changes.join("; ")}.`,
      details: { changes },
      actorEmail,
    });
  }
}

export interface ReplaceModelResult {
  summary: number;
  translation: number;
  qa: number;
  wordbook: number;
  youtube: number;
  queuedJobs: number;
}

/**
 * Bulk-replaces a model across all 5 columns of `user_settings`.
 * Passing `toModelId: null` moves affected selections to Default (stores null).
 * For `youtubeModel`, if the target model does not support video, it is reset
 * to null (Default) so users never get stuck with a non-video YouTube model.
 * Never mutates historical tables (`summaries`, `summary_translations`,
 * `article_questions`, `ai_usage`, `articles`).
 */
export async function replaceModelForAllUsers(
  db: Db,
  params: {
    fromModelId: string;
    toModelId: string | null;
    updateQueuedJobs: boolean;
    actorEmail: string | null;
  },
): Promise<ReplaceModelResult> {
  const { fromModelId, toModelId, updateQueuedJobs, actorEmail } = params;
  if (toModelId === fromModelId) throw new Error("Target model must differ from the source model.");

  let targetModel: AiModel | null = null;
  if (toModelId !== null) {
    const [row] = await db.select().from(aiModels).where(eq(aiModels.id, toModelId)).limit(1);
    if (!row || row.visibility !== "public" || !row.available) {
      throw new Error("Replacement model must be public and available.");
    }
    targetModel = row;
  }

  const youtubeTarget = targetModel && targetModel.supportsVideo ? targetModel.id : null;

  const rSummary = await db
    .update(userSettings)
    .set({ defaultModel: toModelId })
    .where(eq(userSettings.defaultModel, fromModelId))
    .returning({ userId: userSettings.userId });
  const rTranslation = await db
    .update(userSettings)
    .set({ translationModel: toModelId })
    .where(eq(userSettings.translationModel, fromModelId))
    .returning({ userId: userSettings.userId });
  const rQa = await db
    .update(userSettings)
    .set({ qaModel: toModelId })
    .where(eq(userSettings.qaModel, fromModelId))
    .returning({ userId: userSettings.userId });
  const rWordbook = await db
    .update(userSettings)
    .set({ wordbookModel: toModelId })
    .where(eq(userSettings.wordbookModel, fromModelId))
    .returning({ userId: userSettings.userId });
  const rYoutube = await db
    .update(userSettings)
    .set({ youtubeModel: youtubeTarget })
    .where(eq(userSettings.youtubeModel, fromModelId))
    .returning({ userId: userSettings.userId });

  let queuedJobs = 0;
  if (updateQueuedJobs) {
    const defaults = await getModelDefaults(db);
    const jobTarget = toModelId ?? defaults.summary;
    const updatedJobs = await db
      .update(jobs)
      .set({
        payload: sql`jsonb_set(${jobs.payload}, '{model}', to_jsonb(${jobTarget}::text))`,
      })
      .where(and(inArray(jobs.status, ["queued", "running"]), sql`${jobs.payload}->>'model' = ${fromModelId}`))
      .returning({ id: jobs.id });
    queuedJobs = updatedJobs.length;
  }

  if (toModelId !== null) {
    await db.update(aiModels).set({ replacedByModelId: toModelId }).where(eq(aiModels.id, fromModelId));
  }

  const result: ReplaceModelResult = {
    summary: rSummary.length,
    translation: rTranslation.length,
    qa: rQa.length,
    wordbook: rWordbook.length,
    youtube: rYoutube.length,
    queuedJobs,
  };
  const totalSelections = result.summary + result.translation + result.qa + result.wordbook + result.youtube;
  const targetLabel = toModelId ?? "Default";

  await logHistory(db, {
    eventType: "replaced",
    modelId: fromModelId,
    summary: `Replaced ${fromModelId} → ${targetLabel} (${totalSelections} selection(s)${queuedJobs ? `, ${queuedJobs} job(s)` : ""}).`,
    details: { fromModelId, toModelId, ...result },
    actorEmail,
  });

  return result;
}

function shortLabelFromLabel(label: string, id: string): string {
  const parts = label.trim().split(/\s+/);
  return parts.length > 0 ? parts[parts.length - 1]! : id;
}

/** Extracts a ModelPrice from an `ai_models` row when both input and output prices are set. */
export function priceFromCatalogModel(
  model: Pick<
    AiModel,
    "inputPriceUsd" | "outputPriceUsd" | "longPromptOverTokens" | "longPromptInputPriceUsd" | "longPromptOutputPriceUsd"
  >,
): ModelPrice | null {
  if (model.inputPriceUsd == null || model.outputPriceUsd == null) return null;
  const longPrompt =
    model.longPromptOverTokens != null &&
    model.longPromptInputPriceUsd != null &&
    model.longPromptOutputPriceUsd != null
      ? {
          overInputTokens: model.longPromptOverTokens,
          input: model.longPromptInputPriceUsd,
          output: model.longPromptOutputPriceUsd,
        }
      : undefined;
  return longPrompt
    ? { input: model.inputPriceUsd, output: model.outputPriceUsd, longPrompt }
    : { input: model.inputPriceUsd, output: model.outputPriceUsd };
}

/** Loads runtime metadata (provider, fallback flag, DB pricing) for one catalog model. */
export async function getCatalogModelRuntime(db: Db, modelId: string): Promise<CatalogModelRuntime | null> {
  const [row] = await db.select().from(aiModels).where(eq(aiModels.id, modelId)).limit(1);
  if (!row) return null;
  const provider: ModelProvider =
    row.provider === "anthropic" || row.provider === "google"
      ? row.provider
      : modelProvider(row.id) === "google"
        ? "google"
        : "anthropic";
  return {
    id: row.id,
    provider,
    label: row.label,
    serverFallback: row.serverFallback,
    price: priceFromCatalogModel(row),
  };
}

/** Maps catalog model IDs to their display labels for UI surfaces and exports. */
export async function getCatalogLabelMap(db: Db): Promise<Record<string, string>> {
  const rows = await db.select({ id: aiModels.id, label: aiModels.label }).from(aiModels);
  return Object.fromEntries(rows.map((row) => [row.id, row.label]));
}

function priceColumnsFor(price: ModelPrice | null) {
  if (!price) return {};
  return {
    inputPriceUsd: price.input,
    outputPriceUsd: price.output,
    longPromptOverTokens: price.longPrompt?.overInputTokens ?? null,
    longPromptInputPriceUsd: price.longPrompt?.input ?? null,
    longPromptOutputPriceUsd: price.longPrompt?.output ?? null,
  };
}

interface FetchedVendorModel {
  id: string;
  label: string;
  supportsVideo: boolean;
  releasedAt: Date | null;
}

const MAX_VENDOR_PAGES = 10;

async function fetchAnthropicModels(): Promise<FetchedVendorModel[]> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) return [];
  const results: FetchedVendorModel[] = [];
  let afterId: string | undefined;

  for (let page = 0; page < MAX_VENDOR_PAGES; page += 1) {
    const params = new URLSearchParams({ limit: "100" });
    if (afterId) params.set("after_id", afterId);
    const res = await fetch(`https://api.anthropic.com/v1/models?${params.toString()}`, {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Anthropic returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      data?: Array<{ id?: string; display_name?: string; created_at?: string }>;
      has_more?: boolean;
      last_id?: string | null;
    };
    for (const item of data.data ?? []) {
      if (typeof item.id === "string" && item.id.length > 0) {
        results.push({
          id: item.id,
          label: item.display_name?.trim() || item.id,
          supportsVideo: false,
          releasedAt: parseReleaseDate(item.created_at),
        });
      }
    }
    if (!data.has_more || !data.last_id || data.last_id === afterId) break;
    afterId = data.last_id;
  }
  return results;
}

async function fetchGeminiModels(): Promise<FetchedVendorModel[]> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return [];
  const results: FetchedVendorModel[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_VENDOR_PAGES; page += 1) {
    const params = new URLSearchParams({ key, pageSize: "100" });
    if (pageToken) params.set("pageToken", pageToken);
    const url = `https://generativelanguage.googleapis.com/v1beta/models?${params.toString()}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Google returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }>;
      nextPageToken?: string;
    };
    for (const m of data.models ?? []) {
      if (typeof m.name !== "string" || !(m.supportedGenerationMethods?.includes("generateContent") ?? false)) continue;
      const id = m.name.replace(/^models\//, "");
      results.push({
        id,
        label: m.displayName?.trim() || id,
        supportsVideo: id.startsWith("gemini-") && !/(embedding|tts|image|imagen|aqa)/i.test(id),
        releasedAt: null,
      });
    }
    if (!data.nextPageToken || data.nextPageToken === pageToken) break;
    pageToken = data.nextPageToken;
  }
  return results;
}

/**
 * Syncs available models from each configured vendor API.
 * Partial failures never mark another provider's models as missing.
 * New models land in `discovered` with pricing and release dates populated from
 * vendor APIs / live metadata feeds / curated rates when known; existing rows
 * missing prices or release dates are backfilled without overwriting admin edits.
 */
export async function fetchVendorModels(db: Db, actorEmail: string | null): Promise<VendorFetchResult> {
  const discovered: string[] = [];
  const pricedUpdated: string[] = [];
  const markedUnavailable: string[] = [];
  const errors: Array<{ provider: ModelProvider; message: string }> = [];
  const syncedProviders: ModelProvider[] = [];

  const providers: Array<{ provider: ModelProvider; configured: boolean; fetcher: typeof fetchAnthropicModels }> = [
    { provider: "anthropic", configured: isProviderConfigured("anthropic"), fetcher: fetchAnthropicModels },
    { provider: "google", configured: isProviderConfigured("google"), fetcher: fetchGeminiModels },
  ];

  const configuredProviders = providers.filter((p) => p.configured).map((p) => p.provider);
  const [existingRows, liveMetadata] = await Promise.all([
    db.select().from(aiModels),
    fetchLiveVendorMetadata(configuredProviders),
  ]);
  const existingById = new Map(existingRows.map((m) => [m.id, m]));
  const now = new Date();

  for (const { provider, configured, fetcher } of providers) {
    if (!configured) continue;
    let fetched: FetchedVendorModel[];
    try {
      fetched = await fetcher();
    } catch (err) {
      errors.push({ provider, message: err instanceof Error ? err.message : String(err) });
      continue;
    }

    syncedProviders.push(provider);
    const seenIds = new Set<string>();

    for (const item of fetched) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      const existing = existingById.get(item.id);
      const resolvedPrice = resolveVendorPrice(item.id, liveMetadata.prices, now);
      const resolvedReleaseDate = resolveVendorReleaseDate(item.id, {
        vendorCreatedAt: item.releasedAt,
        liveReleaseDates: liveMetadata.releaseDates,
      });
      if (!existing) {
        await db
          .insert(aiModels)
          .values({
            id: item.id,
            provider,
            label: item.label,
            shortLabel: shortLabelFromLabel(item.label, item.id),
            visibility: "discovered",
            supportsVideo: item.supportsVideo,
            serverFallback: provider === "anthropic" ? defaultServerFallback(item.id) : false,
            releasedAt: resolvedReleaseDate,
            ...priceColumnsFor(resolvedPrice),
            available: true,
            firstSeenAt: now,
            lastSeenAt: now,
          })
          .onConflictDoNothing();
        discovered.push(item.id);
      } else {
        const needsPrice = existing.inputPriceUsd == null || existing.outputPriceUsd == null;
        const pricePatch = needsPrice && resolvedPrice ? priceColumnsFor(resolvedPrice) : {};
        const releasePatch = existing.releasedAt == null && resolvedReleaseDate ? { releasedAt: resolvedReleaseDate } : {};
        await db
          .update(aiModels)
          .set({ lastSeenAt: now, available: true, ...pricePatch, ...releasePatch })
          .where(eq(aiModels.id, item.id));
        if (needsPrice && resolvedPrice) {
          pricedUpdated.push(item.id);
        }
      }
    }

    for (const row of existingRows) {
      if (row.provider === provider && row.available && !seenIds.has(row.id)) {
        await db.update(aiModels).set({ available: false }).where(eq(aiModels.id, row.id));
        markedUnavailable.push(row.id);
        await logHistory(db, {
          eventType: "unavailable",
          modelId: row.id,
          summary: `${row.id} was missing from ${provider} fetch and marked unavailable.`,
          details: { provider },
          actorEmail: "system",
        });
      }
    }
  }

  await logHistory(db, {
    eventType: "fetched",
    summary: `Fetched vendors (${syncedProviders.join(", ") || "none"}): ${discovered.length} discovered${pricedUpdated.length ? `, ${pricedUpdated.length} priced` : ""}, ${markedUnavailable.length} unavailable${errors.length ? `, ${errors.length} error(s)` : ""}.`,
    details: { discovered, pricedUpdated, markedUnavailable, errors, syncedProviders },
    actorEmail,
  });

  return { discovered, pricedUpdated, markedUnavailable, errors, syncedProviders };
}

export interface ProviderHealthResult {
  provider: ModelProvider;
  configured: boolean;
  ok: boolean;
  outOfCredit: boolean;
  modelId: string | null;
  status: number | null;
  latencyMs: number | null;
  error: string | null;
}

function isOutOfCreditError(status: number, message: string): boolean {
  if (status === 402 || status === 429) return true;
  return /credit|balance|billing|depleted|quota|insufficient/i.test(message);
}

function extractApiErrorMessage(bodyText: string, status: number): string {
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } };
    if (typeof parsed?.error?.message === "string" && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
  } catch {
    // Fall back to raw text snippet.
  }
  const trimmed = bodyText.trim();
  return trimmed ? trimmed.slice(0, 240) : `HTTP ${status}`;
}

function pickCheapestModel(rows: AiModel[], provider: ModelProvider): string | null {
  const candidates = rows
    .filter((m) => m.provider === provider && m.available)
    .sort((a, b) => {
      const aPrice = a.inputPriceUsd ?? Number.MAX_SAFE_INTEGER;
      const bPrice = b.inputPriceUsd ?? Number.MAX_SAFE_INTEGER;
      return aPrice - bPrice;
    });
  return candidates[0]?.id ?? null;
}

/**
 * Runs a minimal 1-token generation call per configured provider to confirm
 * the API key can actually generate responses (and has remaining credit).
 */
export async function checkProviderHealth(db: Db): Promise<ProviderHealthResult[]> {
  const rows = await db.select().from(aiModels);
  const results: ProviderHealthResult[] = [];

  for (const provider of ["anthropic", "google"] as const) {
    const configured = isProviderConfigured(provider);
    if (!configured) {
      results.push({
        provider,
        configured: false,
        ok: false,
        outOfCredit: false,
        modelId: null,
        status: null,
        latencyMs: null,
        error: "API key not configured.",
      });
      continue;
    }

    const modelId = pickCheapestModel(rows, provider) ?? (provider === "anthropic" ? "claude-haiku-5-5" : "gemini-4-hydrogen");
    const started = Date.now();
    try {
      let res: Response;
      if (provider === "anthropic") {
        res = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": process.env.ANTHROPIC_API_KEY!.trim(),
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: modelId,
            max_tokens: 1,
            messages: [{ role: "user", content: "hi" }],
          }),
          signal: AbortSignal.timeout(15_000),
        });
      } else {
        const key = process.env.GEMINI_API_KEY!.trim();
        res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(key)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: "hi" }] }],
              generationConfig: { maxOutputTokens: 1 },
            }),
            signal: AbortSignal.timeout(15_000),
          },
        );
      }
      const latencyMs = Date.now() - started;
      if (res.ok) {
        results.push({
          provider,
          configured: true,
          ok: true,
          outOfCredit: false,
          modelId,
          status: res.status,
          latencyMs,
          error: null,
        });
      } else {
        const msg = extractApiErrorMessage(await res.text(), res.status);
        results.push({
          provider,
          configured: true,
          ok: false,
          outOfCredit: isOutOfCreditError(res.status, msg),
          modelId,
          status: res.status,
          latencyMs,
          error: msg,
        });
      }
    } catch (err) {
      results.push({
        provider,
        configured: true,
        ok: false,
        outOfCredit: false,
        modelId,
        status: null,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return results;
}
