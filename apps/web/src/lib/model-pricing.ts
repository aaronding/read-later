import {
  lookupKnownModelPrice,
  modelIdCandidates,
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
  cost?: ModelsDevCost;
}

interface ModelsDevProvider {
  models?: Record<string, ModelsDevModel>;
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
 * Fetches live USD-per-1M-token pricing from models.dev for the requested
 * providers. Best-effort: returns an empty map on network/parse failures so
 * vendor model discovery still succeeds with curated fallback pricing.
 */
export async function fetchLiveVendorPrices(providers: readonly ModelProvider[]): Promise<Map<string, ModelPrice>> {
  const prices = new Map<string, ModelPrice>();
  if (providers.length === 0) return prices;

  try {
    const res = await fetch(MODELS_DEV_API_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return prices;
    const payload = (await res.json()) as Record<string, ModelsDevProvider | undefined>;
    for (const provider of providers) {
      const models = payload?.[provider]?.models;
      if (!models || typeof models !== "object") continue;
      for (const [key, entry] of Object.entries(models)) {
        const parsed = parseModelsDevCost(entry?.cost);
        if (!parsed) continue;
        const id = typeof entry?.id === "string" && entry.id.trim() ? entry.id.trim() : key;
        prices.set(id.toLowerCase(), parsed);
      }
    }
  } catch {
    // Best-effort live pricing; fall back to curated table.
  }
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
