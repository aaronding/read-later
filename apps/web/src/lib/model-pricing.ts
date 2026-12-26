import {
  lookupKnownModelPrice,
  lookupKnownReleaseDate,
  modelIdCandidates,
  parseReleaseDate,
  type ModelPrice,
  type ModelProvider,
} from "@/config/models";

const MODELS_DEV_API_URL = "https://models.dev/api.json";

interface ModelsDevCost {
  input?: unknown;
  output?: unknown;
  context_over_200k?: {
    input?: unknown;
    output?: unknown;
  };
}

interface ModelsDevModel {
  id?: unknown;
  release_date?: unknown;
  cost?: ModelsDevCost;
}

interface ModelsDevProvider {
  models?: Record<string, ModelsDevModel>;
}

export interface LiveVendorMetadata {
  prices: Map<string, ModelPrice>;
  releaseDates: Map<string, Date>;
}

function isValidPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseModelsDevCost(cost: ModelsDevCost | undefined): ModelPrice | null {
  if (!cost || !isValidPrice(cost.input) || !isValidPrice(cost.output)) return null;
  const over200k = cost.context_over_200k;
  const longPrompt =
    over200k && isValidPrice(over200k.input) && isValidPrice(over200k.output)
      ? { overInputTokens: 200_000, input: over200k.input, output: over200k.output }
      : undefined;
  return longPrompt ? { input: cost.input, output: cost.output, longPrompt } : { input: cost.input, output: cost.output };
}

/**
 * Fetches live USD-per-1M-token pricing and release dates from models.dev for
 * the requested providers. Best-effort: returns empty maps on network/parse
 * failures so vendor model discovery still succeeds with curated fallbacks.
 */
export async function fetchLiveVendorMetadata(providers: readonly ModelProvider[]): Promise<LiveVendorMetadata> {
  const prices = new Map<string, ModelPrice>();
  const releaseDates = new Map<string, Date>();
  if (providers.length === 0) return { prices, releaseDates };

  try {
    const res = await fetch(MODELS_DEV_API_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return { prices, releaseDates };
    const payload = (await res.json()) as Record<string, ModelsDevProvider | undefined>;
    for (const provider of providers) {
      const models = payload?.[provider]?.models;
      if (!models || typeof models !== "object") continue;
      for (const [key, entry] of Object.entries(models)) {
        const id = (typeof entry?.id === "string" && entry.id.trim() ? entry.id.trim() : key).toLowerCase();
        const parsedCost = parseModelsDevCost(entry?.cost);
        if (parsedCost) {
          prices.set(id, parsedCost);
        }
        const parsedRelease = parseReleaseDate(entry?.release_date);
        if (parsedRelease) {
          releaseDates.set(id, parsedRelease);
        }
      }
    }
  } catch {
    // Best-effort live metadata; fall back to curated tables.
  }
  return { prices, releaseDates };
}

/** Convenience wrapper returning just the live prices map. */
export async function fetchLiveVendorPrices(providers: readonly ModelProvider[]): Promise<Map<string, ModelPrice>> {
  const { prices } = await fetchLiveVendorMetadata(providers);
  return prices;
}

/**
 * Resolves pricing for a vendor model ID by combining live pricing (when
 * available) with the curated fallback table. Preserves long-prompt tiers
 * from the curated table when the live feed only supplies base rates, and
 * avoids letting a $0/$0 placeholder override a known paid rate.
 */
export function resolveVendorPrice(
  modelId: string,
  livePrices?: ReadonlyMap<string, ModelPrice>,
  now: Date = new Date(),
): ModelPrice | null {
  const curated = lookupKnownModelPrice(modelId, now);
  if (livePrices && livePrices.size > 0) {
    for (const candidate of modelIdCandidates(modelId)) {
      const live = livePrices.get(candidate);
      if (!live) continue;
      if (live.input === 0 && live.output === 0 && curated && (curated.input > 0 || curated.output > 0)) {
        return curated;
      }
      if (!live.longPrompt && curated?.longPrompt) {
        return { ...live, longPrompt: curated.longPrompt };
      }
      return live;
    }
  }
  return curated;
}

/**
 * Resolves a model's release date, preferring direct vendor API metadata
 * (Anthropic `created_at`), then live `models.dev` `release_date`, then the
 * curated official table / date-stamped model ID fallback.
 */
export function resolveVendorReleaseDate(
  modelId: string,
  options?: {
    vendorCreatedAt?: Date | null;
    liveReleaseDates?: ReadonlyMap<string, Date>;
  },
): Date | null {
  if (options?.vendorCreatedAt && !Number.isNaN(options.vendorCreatedAt.getTime())) {
    return options.vendorCreatedAt;
  }
  const liveDates = options?.liveReleaseDates;
  if (liveDates && liveDates.size > 0) {
    for (const candidate of modelIdCandidates(modelId)) {
      const live = liveDates.get(candidate);
      if (live) return live;
    }
  }
  return lookupKnownReleaseDate(modelId);
}
