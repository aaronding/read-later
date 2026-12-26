import type { ModelVisibility } from "@/db/schema";

export type ModelSortKey =
  | "release_desc_price_asc"
  | "release_asc"
  | "price_asc"
  | "price_desc"
  | "name_asc"
  | "visibility";

export interface SortableCatalogModel {
  id: string;
  provider: string;
  label: string;
  visibility: ModelVisibility;
  inputPriceUsd: number | null;
  outputPriceUsd: number | null;
  releasedAt: Date | string | null;
}

const VISIBILITY_ORDER: Record<ModelVisibility, number> = {
  public: 0,
  admin: 1,
  discovered: 2,
  retired: 3,
};

/** Formats a release timestamp as UTC `YYYY-MM-DD`, or null when absent/invalid. */
export function formatReleaseDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

/** UTC day key (ms at UTC midnight) so models launched the same day tie on release date and break ties by price. */
function releaseDayMs(value: Date | string | null | undefined): number | null {
  const iso = formatReleaseDate(value);
  if (!iso) return null;
  return Date.parse(`${iso}T00:00:00Z`);
}

function compareReleaseDate(a: SortableCatalogModel, b: SortableCatalogModel, direction: "desc" | "asc"): number {
  const aDay = releaseDayMs(a.releasedAt);
  const bDay = releaseDayMs(b.releasedAt);
  if (aDay === null && bDay === null) return 0;
  if (aDay === null) return 1;
  if (bDay === null) return -1;
  return direction === "desc" ? bDay - aDay : aDay - bDay;
}

function comparePrice(a: SortableCatalogModel, b: SortableCatalogModel, direction: "asc" | "desc"): number {
  const aPriced = a.inputPriceUsd != null && a.outputPriceUsd != null;
  const bPriced = b.inputPriceUsd != null && b.outputPriceUsd != null;
  if (!aPriced && !bPriced) return 0;
  if (!aPriced) return 1;
  if (!bPriced) return -1;
  const inDiff = direction === "asc" ? a.inputPriceUsd! - b.inputPriceUsd! : b.inputPriceUsd! - a.inputPriceUsd!;
  if (inDiff !== 0) return inDiff;
  return direction === "asc" ? a.outputPriceUsd! - b.outputPriceUsd! : b.outputPriceUsd! - a.outputPriceUsd!;
}

/**
 * Sorts catalog models. Default is release date descending (newest first),
 * then price ascending (lowest first), then label ascending. Unpriced or
 * undated rows always stay after known values.
 */
export function sortCatalogModels<T extends SortableCatalogModel>(
  models: readonly T[],
  sortBy: ModelSortKey = "release_desc_price_asc",
): T[] {
  return [...models].sort((a, b) => {
    switch (sortBy) {
      case "release_desc_price_asc": {
        const r = compareReleaseDate(a, b, "desc");
        if (r !== 0) return r;
        const p = comparePrice(a, b, "asc");
        if (p !== 0) return p;
        return a.label.localeCompare(b.label);
      }
      case "release_asc": {
        const r = compareReleaseDate(a, b, "asc");
        if (r !== 0) return r;
        const p = comparePrice(a, b, "asc");
        if (p !== 0) return p;
        return a.label.localeCompare(b.label);
      }
      case "price_asc": {
        const p = comparePrice(a, b, "asc");
        if (p !== 0) return p;
        const r = compareReleaseDate(a, b, "desc");
        if (r !== 0) return r;
        return a.label.localeCompare(b.label);
      }
      case "price_desc": {
        const p = comparePrice(a, b, "desc");
        if (p !== 0) return p;
        const r = compareReleaseDate(a, b, "desc");
        if (r !== 0) return r;
        return a.label.localeCompare(b.label);
      }
      case "name_asc":
        return a.label.localeCompare(b.label);
      case "visibility": {
        const vDiff = (VISIBILITY_ORDER[a.visibility] ?? 9) - (VISIBILITY_ORDER[b.visibility] ?? 9);
        if (vDiff !== 0) return vDiff;
        const r = compareReleaseDate(a, b, "desc");
        if (r !== 0) return r;
        const p = comparePrice(a, b, "asc");
        if (p !== 0) return p;
        return a.label.localeCompare(b.label);
      }
    }
  });
}
